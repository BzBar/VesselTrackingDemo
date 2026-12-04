// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLayers } from '../../stores/layers.ts';
import { addArcGisLayer } from '../gis/actions.ts';
import { addManagedApi } from '../sources/api.ts';
import { useSources } from '../sources/store.ts';
import { resetClientState } from './session.ts';

// Every API reply waits until release(): lets a test sign out while a request is in flight.
const paths: string[] = [];
function slowApi(bodies: Record<string, unknown>) {
  paths.length = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, location.origin).pathname;
      paths.push(path);
      if (path !== '/api/v1/auth/csrf') await gate;
      return new Response(JSON.stringify(bodies[path] ?? { csrf_token: 't' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
  return () => release();
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetClientState();
});

describe('sign-out during an in-flight action', () => {
  it('drops a source whose test returns after the reset', async () => {
    const release = slowApi({ '/api/v1/feeds/demo-ais': { adapterType: 'ais_demo', sample: [] } });
    const pending = addManagedApi({
      alias: 'A',
      domain: 'vessel',
      endpointUrl: '/api/v1/feeds/demo-ais',
      authToken: '',
    });
    resetClientState();
    release();
    await pending;
    expect(useSources.getState().managedApis).toEqual([]);
  });

  it('does not store an ArcGIS layer whose probe returns after the reset', async () => {
    const release = slowApi({ '/api/v1/gis/arcgis/probe': { serviceName: 'X' } });
    const pending = addArcGisLayer('https://example.test/arcgis/rest/services/X/MapServer');
    resetClientState();
    release();
    await pending;
    expect(useLayers.getState().gisLayers).toEqual([]);
    expect(paths).not.toContain('/api/v1/gis/layers');
  });

  it('still adds when the session did not change', async () => {
    const release = slowApi({ '/api/v1/feeds/demo-ais': { adapterType: 'ais_demo', sample: [] } });
    const pending = addManagedApi({
      alias: 'A',
      domain: 'vessel',
      endpointUrl: '/api/v1/feeds/demo-ais',
      authToken: '',
    });
    release();
    await pending;
    expect(useSources.getState().managedApis.map((m) => m.alias)).toEqual(['A']);
  });
});
