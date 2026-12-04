// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, screen, waitFor } from '@testing-library/react';
import L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addArcGisLayer, toOverlay } from '../../features/gis/actions.ts';
import { resetClientState } from '../../features/layout/session.ts';
import { useLayers } from '../../stores/layers.ts';
import { clearCookies, fakeApi } from '../../test/fakeApi.ts';
import { createTestMap, renderOnMap } from '../../test/leafletMap.tsx';
import { GisOverlaysLayer } from './gisOverlays.tsx';

const ID = '33333333-3333-3333-3333-333333333333';
const URL_FS = 'https://gis.example.test/arcgis/rest/services/Blocks/FeatureServer/0';
const POINT = {
  type: 'Feature',
  id: 1,
  geometry: { type: 'Point', coordinates: [101, 9] },
  properties: {},
};
const collection = (truncated = false) => ({
  ok: true,
  truncated,
  geojson: { type: 'FeatureCollection', features: [POINT] },
});
const serverLayer = (kind: string, style: Record<string, string | number>) => ({
  id: ID,
  name: 'Blocks',
  kind,
  service_url: kind === 'shapefile' ? null : URL_FS,
  style,
  visible_default: true,
  feature_count: kind === 'shapefile' ? 1 : 0,
});

let map: L.Map;
beforeEach(() => {
  resetClientState();
  map = createTestMap();
});
afterEach(() => {
  cleanup();
  map.remove();
  vi.unstubAllGlobals();
  clearCookies();
});

const render = () =>
  renderOnMap(
    map,
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <GisOverlaysLayer />
    </QueryClientProvider>,
  );
const markers = () => {
  let n = 0;
  map.eachLayer((l) => {
    if (l instanceof L.CircleMarker) n++;
  });
  return n;
};
const paths = (calls: Request[]) => calls.map((r) => new URL(r.url).pathname);

describe('FeatureServer overlays', () => {
  it('a viewer draws a stored FeatureServer layer without the gis:manage proxy', async () => {
    const calls = fakeApi({
      [`GET /api/v1/gis/layers/${ID}/features`]: { body: collection() },
      'GET /api/v1/gis/arcgis/feature': { status: 403, body: { error: { message: 'Forbidden' } } },
    });
    const layer = toOverlay(
      serverLayer('shapefile', { origin: 'arcgis_featureserver', serviceUrl: URL_FS }) as never,
    );
    expect(layer.kind).toBe('arcgis_featureserver');
    useLayers.setState({ gisLayers: [layer] });
    render();
    await waitFor(() => expect(markers()).toBe(1));
    expect(paths(calls)).not.toContain('/api/v1/gis/arcgis/feature');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says why an old layer without stored features does not draw, and warns on truncation', async () => {
    fakeApi({
      'GET /api/v1/gis/arcgis/feature': { status: 403, body: { error: { message: 'Forbidden' } } },
      [`GET /api/v1/gis/layers/${ID}/features`]: { body: collection(true) },
    });
    const old = toOverlay(serverLayer('arcgis_featureserver', {}) as never);
    const stored = { ...toOverlay(serverLayer('shapefile', {}) as never), id: ID, name: 'Big' };
    useLayers.setState({ gisLayers: [{ ...old, id: 'old' }, stored] });
    render();
    expect(await screen.findByText(/"Blocks": needs GIS rights to load/)).toBeTruthy();
    expect(await screen.findByText(/"Big": too many features here/)).toBeTruthy();
  });

  it('adding a FeatureServer stores its features once and reports truncation', async () => {
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'POST /api/v1/gis/arcgis/probe': { body: { serviceName: 'Blocks' } },
      'GET /api/v1/gis/arcgis/feature': { body: collection(true) },
      'POST /api/v1/gis/layers': { status: 201, body: {} },
    });
    expect(await addArcGisLayer(URL_FS)).toBe(
      'Stored the first 1 features only: the service has more.',
    );
    const post = calls.find((r) => r.method === 'POST' && r.url.endsWith('/gis/layers'))!;
    expect(await post.json()).toMatchObject({
      kind: 'shapefile',
      geojson: { features: [POINT] },
      style: { origin: 'arcgis_featureserver', serviceUrl: URL_FS },
    });
  });
});
