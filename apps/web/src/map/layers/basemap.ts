import L from 'leaflet';
import { useEffect } from 'react';
import { useMapStore } from '../../stores/map.ts';
import { useUi } from '../../stores/ui.ts';
import type { BasemapId } from '../../types/tracking.ts';
import { useMap } from '../context.ts';

// shortcut: hard-coded tile sources, T-304 moves them to the API (`/basemaps`).
const BASEMAP_URLS: Record<Exclude<BasemapId, 'auto_theme'>, { url: string; attr: string }> = {
  carto_dark: {
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  carto_voyager: {
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  osm_standard: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attr: '&copy; OpenStreetMap contributors',
  },
  esri_ocean: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}',
    attr: '&copy; Esri, GEBCO, NOAA',
  },
};

// 'auto_theme' follows the dark/light switch.
export function BasemapLayer() {
  const map = useMap();
  const basemapId = useMapStore((s) => s.basemapId);
  const isDark = useUi((s) => s.isDark);
  useEffect(() => {
    const id = basemapId === 'auto_theme' ? (isDark ? 'carto_dark' : 'carto_voyager') : basemapId;
    const cfg = BASEMAP_URLS[id];
    const layer = L.tileLayer(cfg.url, { attribution: cfg.attr, maxZoom: 18 }).addTo(map);
    layer.bringToBack();
    return () => {
      layer.remove();
    };
  }, [map, basemapId, isDark]);
  return null;
}
