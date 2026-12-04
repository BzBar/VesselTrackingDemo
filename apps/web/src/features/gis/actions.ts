import { api, call } from '../../api/client.ts';
import { addGisLayer, useLayers } from '../../stores/layers.ts';
import { focusLocation } from '../../stores/map.ts';
import { setActiveTab } from '../../stores/ui.ts';
import type { GeoJsonFeatureCollection } from '../../types/tracking.ts';
import {
  buildSampleGulfCorridorShpFile,
  convertShapefilePolygonsToGeofences,
  parseShapefileUpload,
} from '../../utils/shapefileParser.ts';
import { getGeometryCenter } from '../../utils/spatialMath.ts';
import { addGeofences } from '../geofences/store.ts';
import { sessionGuard } from '../layout/session.ts';

const LAYER_COLORS = ['#06B6D4', '#F59E0B', '#10B981', '#8B5CF6', '#EC4899'];
const nextColor = () => LAYER_COLORS[useLayers.getState().gisLayers.length % LAYER_COLORS.length];

export async function uploadShapefile(files: FileList | File[]) {
  const current = sessionGuard();
  const parsed = await parseShapefileUpload(files);
  if (!current()) return;
  addGisLayer({
    id: `shp-${Date.now()}`,
    name: parsed.layerName,
    kind: 'shapefile',
    visible: true,
    opacity: 0.9,
    color: nextColor(),
    crsLabel: parsed.crsLabel,
    featureCount: parsed.featureCount,
    geojson: parsed.geojson,
  });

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

export function promoteLayerToGeofence(layerId: string) {
  const layer = useLayers.getState().gisLayers.find((l) => l.id === layerId);
  if (!layer?.geojson) return;
  const newZones = convertShapefilePolygonsToGeofences(layer.name, layer.geojson, layer.color);
  if (newZones.length > 0) {
    addGeofences(newZones);
    setActiveTab('geofences');
    const center = getGeometryCenter(newZones[0].geometry);
    focusLocation(center[0], center[1], 8);
  }
}

export async function addArcGisLayer(serviceUrl: string) {
  const current = sessionGuard();
  const color = nextColor();
  const meta = await call(api.POST('/api/v1/gis/arcgis/probe', { body: { url: serviceUrl } }));
  const isFeatureLayer = /FeatureServer\/\d+$/i.test(serviceUrl);

  if (isFeatureLayer) {
    const featData = await call(
      api.GET('/api/v1/gis/arcgis/feature', { params: { query: { url: serviceUrl } } }),
    );
    const geojson = featData.geojson as GeoJsonFeatureCollection;
    if (!current()) return;
    addGisLayer({
      id: `arcgis-${Date.now()}`,
      name: meta.serviceName || 'ArcGIS Feature Layer',
      kind: 'arcgis_featureserver',
      visible: true,
      opacity: 0.85,
      color,
      crsLabel: 'WGS84 (outSR=4326)',
      featureCount: geojson.features.length,
      geojson,
      serviceUrl,
    });
    return;
  }

  if (!current()) return;
  addGisLayer({
    id: `arcgis-${Date.now()}`,
    name: meta.serviceName || 'ArcGIS MapServer',
    kind: 'arcgis_mapserver',
    visible: true,
    opacity: 0.8,
    color,
    crsLabel: 'ArcGIS REST',
    featureCount: 1,
    serviceUrl,
    arcgisMeta: {
      serviceName: meta.serviceName || 'ArcGIS MapServer',
      capabilities: meta.capabilities || 'Map',
      isTiled: Boolean(meta.tileInfo),
    },
  });
}
