import { keepPreviousData, useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client.ts';
import { layerFeaturesQuery } from '../../features/gis/actions.ts';
import i18n from '../../i18n/index.ts';
import { useLayers } from '../../stores/layers.ts';
import type { GisOverlayLayer } from '../../types/tracking.ts';
import { useMap } from '../context.ts';

// ArcGIS MapServer: cached tiles when the service is tiled, else one export image per tile.
export function createArcGisMapServerLayer(
  serviceUrl: string,
  isTiled: boolean,
  opacity: number,
  attribution = '', // HTML: escape untrusted text (basemap.ts escapeAttribution)
): L.TileLayer {
  const cleanUrl = serviceUrl.replace(/\/+$/, '');
  const options = { opacity, attribution, crossOrigin: 'anonymous' as const };
  if (isTiled) return L.tileLayer(`${cleanUrl}/tile/{z}/{y}/{x}`, options);

  const DynamicLayer = L.TileLayer.extend({
    getTileUrl(coords: L.Coords) {
      const map = (this as unknown as { _map: L.Map })._map;
      const tileSize = this.getTileSize();
      const nwPoint = coords.scaleBy(tileSize);
      const sePoint = nwPoint.add(tileSize);
      // Web Mercator bbox (the map's CRS): a 4326 image stretched onto a 3857 tile drifts north-south.
      const nw = L.CRS.EPSG3857.project(map.unproject(nwPoint, coords.z));
      const se = L.CRS.EPSG3857.project(map.unproject(sePoint, coords.z));
      const bbox = `${nw.x},${se.y},${se.x},${nw.y}`;
      return `${cleanUrl}/export?bbox=${bbox}&bboxSR=3857&imageSR=3857&size=${tileSize.x},${tileSize.y}&format=png32&transparent=true&f=image`;
    },
  });

  return new (
    DynamicLayer as unknown as new (url: string, opts: L.TileLayerOptions) => L.TileLayer
  )('', options);
}

// Attribute popup built with textContent: shapefile/feature values are untrusted.
function featurePopup(layerName: string, props: Record<string, unknown> | null): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'min-w-[180px] space-y-1';
  const titleEl = document.createElement('div');
  titleEl.className = 'font-semibold mb-1';
  titleEl.textContent = layerName;
  wrapper.appendChild(titleEl);

  if (props && Object.keys(props).length > 0) {
    for (const [k, v] of Object.entries(props).slice(0, 6)) {
      const row = document.createElement('div');
      row.className = 'flex justify-between gap-3';
      const keyEl = document.createElement('span');
      keyEl.className = 'opacity-65';
      keyEl.textContent = k;
      const valEl = document.createElement('span');
      valEl.className = 'font-mono';
      valEl.textContent = String(v);
      row.appendChild(keyEl);
      row.appendChild(valEl);
      wrapper.appendChild(row);
    }
  } else {
    const emptyEl = document.createElement('div');
    emptyEl.textContent = i18n.t('map:popup.noAttributes');
    wrapper.appendChild(emptyEl);
  }
  return wrapper;
}

function createGeoJsonLayer(
  layer: GisOverlayLayer,
  geojson: NonNullable<GisOverlayLayer['geojson']>,
): L.GeoJSON {
  return L.geoJSON(geojson as unknown as GeoJSON.GeoJsonObject, {
    style: () => ({
      color: layer.color,
      weight: 2,
      opacity: layer.opacity,
      fillColor: layer.color,
      fillOpacity: layer.opacity * 0.2,
    }),
    pointToLayer: (_feat, latlng) =>
      L.circleMarker(latlng, {
        radius: 5,
        color: layer.color,
        fillColor: layer.color,
        fillOpacity: layer.opacity,
        weight: 1.5,
      }),
    onEachFeature: (feature, leafletLayer) =>
      leafletLayer.bindPopup(
        featurePopup(layer.name, feature.properties as Record<string, unknown> | null),
      ),
  });
}

// View bbox snapped outward to whole degrees: small pans and follow mode reuse cached features.
function viewBbox(map: L.Map): string {
  const b = map.getBounds();
  const w = Math.max(-180, Math.floor(b.getWest()));
  const s = Math.max(-90, Math.floor(b.getSouth()));
  const e = Math.min(180, Math.floor(b.getEast()) + 1);
  const n = Math.min(90, Math.floor(b.getNorth()) + 1);
  return [w, s, Math.max(e, w + 1), Math.max(n, s + 1)].join(',');
}

function useViewBbox(map: L.Map): string {
  const [bbox, setBbox] = useState(() => viewBbox(map));
  useEffect(() => {
    const update = () => setBbox(viewBbox(map));
    map.on('moveend', update);
    return () => {
      map.off('moveend', update);
    };
  }, [map]);
  return bbox;
}

// Stored features of the current view (the API caps a view at 1000) or, for an old FeatureServer
// layer without stored features, the ArcGIS proxy. Says so when it cannot draw everything.
function GeoJsonOverlay({ layer }: { layer: GisOverlayLayer }) {
  const map = useMap();
  const bbox = useViewBbox(map);
  const { data, error } = useQuery({
    ...layerFeaturesQuery(layer, bbox),
    placeholderData: keepPreviousData,
  });
  useEffect(() => {
    if (!data) return;
    const overlay = createGeoJsonLayer(layer, data.geojson).addTo(map);
    return () => {
      overlay.remove();
    };
  }, [map, layer, data]);
  const problem =
    error instanceof ApiError && error.status === 403
      ? 'needs GIS rights to load'
      : error
        ? 'failed to load'
        : data?.truncated
          ? 'too many features here, zoom in to see all'
          : null;
  return (
    problem && (
      <div
        role="status"
        className="rounded px-2 py-1 text-[11px] shadow-sm bg-white/95 dark:bg-dark-panel/95 text-amber-800 dark:text-amber-300"
      >{`"${layer.name}": ${problem}`}</div>
    )
  );
}

// ArcGIS MapServer tiles here; vector layers as GeoJsonOverlay children.
export function GisOverlaysLayer() {
  const map = useMap();
  const gisLayers = useLayers((s) => s.gisLayers);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const layer of gisLayers) {
      if (layer.visible && layer.kind === 'arcgis_mapserver' && layer.serviceUrl) {
        createArcGisMapServerLayer(
          layer.serviceUrl,
          Boolean(layer.arcgisMeta?.isTiled),
          layer.opacity,
        ).addTo(group);
      }
    }
    return () => {
      group.remove();
    };
  }, [map, gisLayers]);
  return (
    <div className="absolute bottom-12 left-3 z-[450] space-y-1">
      {gisLayers
        .filter((l) => l.visible && l.kind !== 'arcgis_mapserver')
        .map((l) => (
          <GeoJsonOverlay key={l.id} layer={l} />
        ))}
    </div>
  );
}
