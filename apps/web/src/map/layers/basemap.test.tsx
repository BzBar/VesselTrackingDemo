// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, waitFor } from '@testing-library/react';
import L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Basemap } from '../../features/gis/basemaps.ts';
import { resetClientState } from '../../features/layout/session.ts';
import { setBasemap } from '../../stores/map.ts';
import { fakeApi, type Reply } from '../../test/fakeApi.ts';
import { createTestMap, renderOnMap } from '../../test/leafletMap.tsx';
import { BasemapLayer, escapeAttribution } from './basemap.ts';

const OCEAN = 'https://gis.test/arcgis/rest/services/Ocean/MapServer';
const XYZ: Basemap = {
  id: 'osm',
  label: 'OSM',
  kind: 'xyz',
  url: 'https://tiles.test/{z}/{x}/{y}.png',
  attribution: '&copy; OSM <img src=x onerror=alert(1)>',
  is_default: true,
  theme: null,
};
const ARCGIS: Basemap = { ...XYZ, id: 'ocean', kind: 'arcgis_mapserver', url: OCEAN };

let map: L.Map;
beforeEach(() => {
  resetClientState();
  map = createTestMap();
});
afterEach(() => {
  cleanup();
  map.remove();
  vi.unstubAllGlobals();
});

function tileLayers(): L.TileLayer[] {
  const out: L.TileLayer[] = [];
  map.eachLayer((l) => {
    if (l instanceof L.TileLayer) out.push(l);
  });
  return out;
}

function renderBasemap(list: Basemap[], service?: Reply) {
  fakeApi(service ? { 'GET /arcgis/rest/services/Ocean/MapServer': service } : {});
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['basemaps'], list);
  return renderOnMap(
    map,
    <QueryClientProvider client={client}>
      <BasemapLayer />
    </QueryClientProvider>,
  );
}

const tileUrl = (layer: L.TileLayer) =>
  layer.getTileUrl(Object.assign(L.point(1, 2), { z: 3 }) as L.Coords);

describe('BasemapLayer', () => {
  it('XYZ: tile template with escaped attribution; removed on unmount', () => {
    const view = renderBasemap([XYZ]);
    const [layer] = tileLayers();
    expect((layer as unknown as { _url: string })._url).toBe(XYZ.url);
    expect(layer.getAttribution!()).toBe('&copy; OSM &lt;img src=x onerror=alert(1)&gt;');
    view.unmount();
    expect(tileLayers()).toHaveLength(0);
  });

  it('ArcGIS with a Web Mercator cache: cached /tile/{z}/{y}/{x}', async () => {
    renderBasemap([ARCGIS], {
      body: { singleFusedMapCache: true, tileInfo: { spatialReference: { wkid: 102100 } } },
    });
    await waitFor(() => expect(tileLayers()).toHaveLength(1));
    expect(tileUrl(tileLayers()[0])).toBe(`${OCEAN}/tile/7/2/1`); // z = map zoom
  });

  it.each<[string, Reply]>([
    ['dynamic service', { body: { singleFusedMapCache: false } }],
    [
      'cache in another projection',
      { body: { singleFusedMapCache: true, tileInfo: { spatialReference: { wkid: 32647 } } } },
    ],
    ['service JSON unreachable', { status: 500 }],
  ])('ArcGIS %s: export images in Web Mercator', async (_name, reply) => {
    renderBasemap([ARCGIS], reply);
    await waitFor(() => expect(tileLayers()).toHaveLength(1));
    const url = tileUrl(tileLayers()[0]);
    expect(url.startsWith(`${OCEAN}/export?bbox=`)).toBe(true);
    expect(url).toContain('bboxSR=3857&imageSR=3857');
  });

  it("switches to the user's pick", async () => {
    renderBasemap([XYZ, { ...XYZ, id: 'b', url: 'https://b.test/{z}/{x}/{y}.png' }]);
    setBasemap('b');
    await waitFor(() =>
      expect((tileLayers()[0] as unknown as { _url: string })._url).toContain('b.test'),
    );
    expect(tileLayers()).toHaveLength(1);
  });
});

it('escapeAttribution keeps entities and neutralises tags', () => {
  expect(escapeAttribution('&copy; A & B <b>x</b>')).toBe('&copy; A &amp; B &lt;b&gt;x&lt;/b&gt;');
});
