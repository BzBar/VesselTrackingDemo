import { queryOptions, useMutation } from '@tanstack/react-query';
import { api, call, queryClient } from '../../api/client.ts';
import { optimistic } from '../../api/optimistic.ts';
import type { components } from '../../api/schema';
import { useLayers } from '../../stores/layers.ts';
import { focusLocation } from '../../stores/map.ts';
import { setActiveTab } from '../../stores/ui.ts';
import type { GeoJsonFeatureCollection, GisOverlayLayer } from '../../types/tracking.ts';
import {
  buildSampleGulfCorridorShpFile,
  convertShapefilePolygonsToGeofences,
  parseShapefileUpload,
} from '../../utils/shapefileParser.ts';
import i18n from '../../i18n/index.ts';
import { getGeometryCenter } from '../../utils/spatialMath.ts';
import { createGeofence, GEOFENCES_KEY } from '../geofences/api.ts';
import { sessionGuard } from '../layout/session.ts';

type LayerIn = components['schemas']['LayerIn'];
type LayerOut = components['schemas']['LayerOut'];
export const LAYERS_KEY = ['gisLayers'];

export const layersQuery = queryOptions({
  queryKey: LAYERS_KEY,
  // shortcut: first 200 layers only (API page max).
  queryFn: async () =>
    (await call(api.GET('/api/v1/gis/layers', { params: { query: { limit: 200 } } }))).items,
});

const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);

// Server layer -> map overlay. Display settings travel in `style`; features load per view.
// A FeatureServer snapshot is stored as a feature layer (the API keeps features for those only);
// `style.origin` restores its kind and `style.serviceUrl` its source.
export const toOverlay = (l: LayerOut): GisOverlayLayer => ({
  id: l.id,
  name: l.name,
  kind: (l.style.origin === 'arcgis_featureserver'
    ? l.style.origin
    : l.kind) as GisOverlayLayer['kind'],
  stored: l.kind === 'shapefile',
  visible: l.visible_default,
  opacity: num(l.style.opacity, 0.85),
  color: str(l.style.color, '#06B6D4'),
  crsLabel: str(l.style.crsLabel, 'WGS84'),
  featureCount: l.feature_count || num(l.style.featureCount, 0),
  serviceUrl:
    l.service_url ?? (typeof l.style.serviceUrl === 'string' ? l.style.serviceUrl : undefined),
  arcgisMeta:
    l.kind === 'arcgis_mapserver'
      ? {
          serviceName: l.name,
          capabilities: str(l.style.capabilities, 'Map'),
          isTiled: l.style.isTiled === true,
        }
      : undefined,
});

// Stored features from the API (bbox-limited, map:view). Only FeatureServer layers saved before
// T-303's fix have none: those go through the ArcGIS proxy, which needs gis:manage.
export const layerFeaturesQuery = (layer: GisOverlayLayer, bbox: string) =>
  queryOptions({
    queryKey: ['gisFeatures', layer.id, layer.stored ? bbox : null],
    queryFn: async () => {
      const { geojson, truncated } = layer.stored
        ? await call(
            api.GET('/api/v1/gis/layers/{layer_id}/features', {
              params: { path: { layer_id: layer.id }, query: { bbox } },
            }),
          )
        : await call(
            api.GET('/api/v1/gis/arcgis/feature', {
              params: { query: { url: layer.serviceUrl ?? '' } },
            }),
          );
      return { geojson: geojson as GeoJsonFeatureCollection, truncated };
    },
    staleTime: 5 * 60_000,
  });

const LAYER_COLORS = ['#06B6D4', '#F59E0B', '#10B981', '#8B5CF6', '#EC4899'];
const nextColor = () => LAYER_COLORS[useLayers.getState().gisLayers.length % LAYER_COLORS.length];

// No-op once signed out: user A's file or service never lands in user B's session.
async function createLayer(body: LayerIn, current: () => boolean) {
  if (!current()) return false;
  await call(api.POST('/api/v1/gis/layers', { body }));
  if (current()) void queryClient.invalidateQueries({ queryKey: LAYERS_KEY });
  return current();
}

export async function uploadShapefile(files: FileList | File[]) {
  const current = sessionGuard();
  const parsed = await parseShapefileUpload(files);
  const saved = await createLayer(
    {
      name: parsed.layerName,
      kind: 'shapefile',
      visible_default: true,
      style: { color: nextColor(), opacity: 0.9, crsLabel: parsed.crsLabel },
      geojson: parsed.geojson as LayerIn['geojson'],
    },
    current,
  );
  if (!saved) return;

  // Zoom to first coordinate if inside Thailand
  const firstFeat = parsed.geojson.features[0];
  if (firstFeat?.geometry) {
    const coords = firstFeat.geometry.coordinates as unknown;
    const findFirstPair = (node: unknown): [number, number] | null => {
      if (!Array.isArray(node) || node.length === 0) return null;
      if (typeof node[0] === 'number' && typeof node[1] === 'number') {
        return [node[1], node[0]];
      }
      return findFirstPair(node[0]);
    };
    const pt = findFirstPair(coords);
    if (pt) focusLocation(pt[0], pt[1], 8);
  }
}

export const loadSampleShapefile = () => uploadShapefile([buildSampleGulfCorridorShpFile()]);

// One geofence per polygon of the stored layer. shortcut: one POST per zone, not atomic (a
// failure leaves the zones created so far), move to a bulk endpoint if layers get large.
export async function promoteLayerToGeofence(layer: GisOverlayLayer) {
  const current = sessionGuard();
  const { geojson } = await call(
    api.GET('/api/v1/gis/layers/{layer_id}/features', {
      params: { path: { layer_id: layer.id } },
    }),
  );
  const zones = convertShapefilePolygonsToGeofences(
    layer.name,
    geojson as GeoJsonFeatureCollection,
    layer.color,
  );
  try {
    for (const zone of zones) {
      if (!current()) return;
      await createGeofence(zone);
    }
  } finally {
    if (current()) void queryClient.invalidateQueries({ queryKey: GEOFENCES_KEY });
  }
  if (zones.length > 0 && current()) {
    setActiveTab('geofences');
    const center = getGeometryCenter(zones[0].geometry);
    focusLocation(center[0], center[1], 8);
  }
}

// Returns a warning when the service had more features than the proxy returned.
export async function addArcGisLayer(serviceUrl: string): Promise<string | null> {
  const current = sessionGuard();
  const color = nextColor();
  const meta = await call(api.POST('/api/v1/gis/arcgis/probe', { body: { url: serviceUrl } }));
  const isFeatureLayer = /FeatureServer\/\d+$/i.test(serviceUrl);

  if (isFeatureLayer) {
    // Snapshot stored in the API so every map:view user can draw it (the proxy needs gis:manage).
    const { geojson, truncated } = await call(
      api.GET('/api/v1/gis/arcgis/feature', { params: { query: { url: serviceUrl } } }),
    );
    const saved = await createLayer(
      {
        name: meta.serviceName || 'ArcGIS Feature Layer',
        kind: 'shapefile',
        visible_default: true,
        geojson: geojson as LayerIn['geojson'],
        style: {
          color,
          opacity: 0.85,
          crsLabel: 'WGS84 (outSR=4326)',
          origin: 'arcgis_featureserver',
          serviceUrl,
        },
      },
      current,
    );
    return saved && truncated
      ? i18n.t('admin:arcgis.truncated', { count: geojson.features.length })
      : null;
  }

  await createLayer(
    {
      name: meta.serviceName || 'ArcGIS MapServer',
      kind: 'arcgis_mapserver',
      service_url: serviceUrl,
      visible_default: true,
      style: {
        color,
        opacity: 0.8,
        crsLabel: 'ArcGIS REST',
        featureCount: 1,
        capabilities: meta.capabilities || 'Map',
        isTiled: Boolean(meta.tileInfo),
      },
    },
    current,
  );
  return null;
}

export const useDeleteLayer = () =>
  useMutation({
    mutationFn: (id: string) =>
      call(api.DELETE('/api/v1/gis/layers/{layer_id}', { params: { path: { layer_id: id } } })),
    ...optimistic<LayerOut, string>(LAYERS_KEY, (ls, id) => ls.filter((l) => l.id !== id)),
  });
