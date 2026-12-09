// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useLayers } from '../../stores/layers.ts';
import { addArcGisLayer } from '../gis/actions.ts';
import { addManagedApi } from '../sources/api.ts';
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

const SOURCE = { id: 's1', alias: 'A', domain: 'vessel', enabled: false };
const INPUT = {
  alias: 'A',
  domain: 'vessel' as const,
  endpointUrl: 'https://ais.example.test/v1',
  authToken: '',
};

afterEach(() => {
  vi.unstubAllGlobals();
  resetClientState();
});

describe('sign-out during an in-flight action', () => {
  it('stops adding a source whose create returns after the reset', async () => {
    const release = slowApi({ '/api/v1/sources': SOURCE });
    const pending = addManagedApi(INPUT);
    resetClientState();
    release();
    expect(await pending).toBe('Signed out: source not added.');
    expect(paths).not.toContain('/api/v1/sources/s1/test');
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
    const release = slowApi({
      '/api/v1/sources': SOURCE,
      '/api/v1/sources/s1/test': { adapterType: 'custom_json', sample: [] },
    });
    const pending = addManagedApi(INPUT);
    release();
    expect(await pending).toMatch(/^Added "A"/);
    expect(paths).toContain('/api/v1/sources/s1/toggle');
  });
});
