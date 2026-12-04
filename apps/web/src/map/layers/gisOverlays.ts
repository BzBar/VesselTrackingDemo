import L from 'leaflet';
import { useEffect } from 'react';
import { useLayers } from '../../stores/layers.ts';
import type { GisOverlayLayer } from '../../types/tracking.ts';
import { useMap } from '../context.ts';

// ArcGIS MapServer: cached tiles when the service is tiled, else one export image per tile.
export function createArcGisMapServerLayer(
  serviceUrl: string,
  isTiled: boolean,
  opacity: number,
): L.TileLayer {
  const cleanUrl = serviceUrl.replace(/\/+$/, '');
  if (isTiled) {
    return L.tileLayer(`${cleanUrl}/tile/{z}/{y}/{x}`, { opacity, crossOrigin: 'anonymous' });
  }

  const DynamicLayer = L.TileLayer.extend({
    getTileUrl(coords: L.Coords) {
      const map = (this as unknown as { _map: L.Map })._map;
      const tileSize = this.getTileSize();
      const nwPoint = coords.scaleBy(tileSize);
      const sePoint = nwPoint.add(tileSize);
      const nw = map.unproject(nwPoint, coords.z);
      const se = map.unproject(sePoint, coords.z);
      const bbox = `${nw.lng},${se.lat},${se.lng},${nw.lat}`;
      return `${cleanUrl}/export?bbox=${bbox}&bboxSR=4326&imageSR=4326&size=${tileSize.x},${tileSize.y}&format=png32&transparent=true&f=image`;
    },
  });

  return new (
    DynamicLayer as unknown as new (url: string, opts: L.TileLayerOptions) => L.TileLayer
  )('', { opacity, crossOrigin: 'anonymous' });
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
    emptyEl.textContent = 'No attribute table';
    wrapper.appendChild(emptyEl);
  }
  return wrapper;
}

function createGeoJsonLayer(layer: GisOverlayLayer): L.GeoJSON {
  return L.geoJSON(layer.geojson as unknown as GeoJSON.GeoJsonObject, {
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

// Shapefile imports and ArcGIS services, in the order of the GIS layer list.
export function GisOverlaysLayer() {
  const map = useMap();
  const gisLayers = useLayers((s) => s.gisLayers);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const layer of gisLayers) {
      if (!layer.visible) continue;
      if (layer.kind === 'arcgis_mapserver' && layer.serviceUrl) {
        createArcGisMapServerLayer(
          layer.serviceUrl,
          Boolean(layer.arcgisMeta?.isTiled),
          layer.opacity,
        ).addTo(group);
      } else if (layer.geojson) {
        createGeoJsonLayer(layer).addTo(group);
      }
    }
    return () => {
      group.remove();
    };
  }, [map, gisLayers]);
  return null;
}
