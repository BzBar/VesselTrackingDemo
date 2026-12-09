import { queryOptions, useQuery } from '@tanstack/react-query';
import L from 'leaflet';
import { useEffect } from 'react';
import { type Basemap, basemapsQuery, resolveBasemap } from '../../features/gis/basemaps.ts';
import { useMapStore } from '../../stores/map.ts';
import { useUi } from '../../stores/ui.ts';
import { useMap } from '../context.ts';
import { createArcGisMapServerLayer } from './gisOverlays.tsx';

const WEB_MERCATOR = [102100, 102113, 3857];

interface ServiceInfo {
  singleFusedMapCache?: boolean;
  tileInfo?: { spatialReference?: { wkid?: number; latestWkid?: number } };
}

// Cached tiles only line up with Leaflet's grid when the cache is Web Mercator; else `export`.
// Read in the browser (ArcGIS sends CORS); failure means export, which every MapServer serves.
const arcgisTiledQuery = (url: string) =>
  queryOptions({
    queryKey: ['arcgis-service', url],
    queryFn: async () => {
      const u = new URL(url);
      u.searchParams.set('f', 'json');
      const res = await fetch(u, { credentials: 'omit' });
      if (!res.ok) throw new Error(`ArcGIS service ${res.status}`);
      const info = (await res.json()) as ServiceInfo;
      const sr = info.tileInfo?.spatialReference;
      return Boolean(
        info.singleFusedMapCache &&
        [sr?.wkid, sr?.latestWkid].some((w) => w !== undefined && WEB_MERCATOR.includes(w)),
      );
    },
    staleTime: Infinity,
  });

// Leaflet renders attribution as HTML: keep entities (&copy;), neutralise tags.
export const escapeAttribution = (text: string) =>
  text
    .replace(/&(?!#?\w+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function basemapLayer(b: Basemap, tiled: boolean): L.TileLayer {
  const attribution = escapeAttribution(b.attribution);
  return b.kind === 'xyz'
    ? L.tileLayer(b.url, { attribution, maxZoom: 18 })
    : createArcGisMapServerLayer(b.url, tiled, 1, attribution);
}

// Basemaps come from GET /basemaps (resolveBasemap: user pick, theme default, any default, first).
export function BasemapLayer() {
  const map = useMap();
  const list = useQuery(basemapsQuery).data;
  const chosen = useMapStore((s) => s.basemapId);
  const isDark = useUi((s) => s.isDark);
  const basemap = resolveBasemap(list ?? [], chosen, isDark);
  const arcgis = basemap?.kind === 'arcgis_mapserver';
  const service = useQuery({ ...arcgisTiledQuery(basemap?.url ?? ''), enabled: arcgis });
  const ready = basemap && (!arcgis || !service.isPending);
  const tiled = service.data ?? false;

  useEffect(() => {
    if (!basemap || !ready) return;
    const layer = basemapLayer(basemap, tiled).addTo(map);
    layer.bringToBack();
    return () => {
      layer.remove();
    };
  }, [map, basemap, ready, tiled]);
  return null;
}
