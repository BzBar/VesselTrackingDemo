// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { trackStore } from '../../stores/tracks.ts';
import { geometryDrawn, useUi } from '../../stores/ui.ts';
import { clearCookies, fakeApi, VIEWER } from '../../test/fakeApi.ts';
import { useAlerts } from '../alerts/store.ts';
import { ServerSync } from '../layout/ServerSync.tsx';
import { resetClientState } from '../layout/session.ts';
import { simulationTick } from '../tracks/simulation.ts';
import { useGeofences } from './store.ts';
import { GEOFENCES_KEY } from './api.ts';
import { GeofenceModalContainer } from './GeofenceModalContainer.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

describe('GeofenceModalContainer', () => {
  it('keeps the form open with the server 422 message, then saves', async () => {
    let status = 422;
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/geofences': { body: { items: [], total: 0, limit: 200, offset: 0 } },
      'POST /api/v1/geofences': () => ({
        status,
        body: {
          error: {
            code: 'validation_error',
            message: 'geometry: invalid polygon (Self-intersection)',
          },
        },
      }),
    });
    queryClient.setQueryData(GEOFENCES_KEY, []);
    geometryDrawn({ kind: 'circle', center: [9, 101], radiusNm: 5 });
    render(
      <QueryClientProvider client={queryClient}>
        <GeofenceModalContainer />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'geometry: invalid polygon (Self-intersection)',
    );
    expect(useUi.getState().draftGeometry).not.toBeNull();
    expect(queryClient.getQueryData(GEOFENCES_KEY)).toEqual([]); // optimistic insert rolled back

    status = 201;
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    await waitFor(() => expect(useUi.getState().draftGeometry).toBeNull());
    expect(useUi.getState().activeTab).toBe('geofences');
    const post = calls.filter((r) => r.method === 'POST').at(-1)!;
    const body = await post.json();
    expect(body).toMatchObject({ geometry: { kind: 'circle', radiusNm: 5 }, source: 'drawn' });
    expect(body).not.toHaveProperty('id');
  });

  it('a new zone around an asset fires exactly one alert (no temp-id duplicate)', async () => {
    const asset = trackStore.getState().assets.find((a) => a.fleetGroup === 'Third-Party Transit')!;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const items: unknown[] = [];
    let posted: object = {};
    fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/geofences': () => ({
        body: { items, total: items.length, limit: 200, offset: 0 },
      }),
      'POST /api/v1/geofences': () => {
        items[0] = { ...posted, id: '44444444-4444-4444-4444-444444444444' };
        return { status: 201, body: items[0] };
      },
    });
    const fetchMock = vi.mocked(fetch);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (input instanceof Request && input.method === 'POST') {
        posted = await input.clone().json();
        await gate;
      }
      return real(input, init);
    });
    geometryDrawn({ kind: 'circle', center: [asset.lat, asset.lon], radiusNm: 30 });
    render(
      <QueryClientProvider client={queryClient}>
        <ServerSync me={VIEWER} />
        <GeofenceModalContainer />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(queryClient.getQueryData(GEOFENCES_KEY)).toEqual([]));
    const presence = new Map();
    const tick = () => act(() => simulationTick(presence, Date.now()));
    fireEvent.click(screen.getByRole('button', { name: 'Save Rule' }));
    await waitFor(() => expect(Object.keys(posted)).not.toHaveLength(0));
    tick(); // request in flight: nothing to evaluate yet
    expect(useGeofences.getState().geofences).toEqual([]);
    release();
    await waitFor(() => expect(useGeofences.getState().geofences).toHaveLength(1));
    tick();
    tick();
    const fired = useAlerts.getState().alerts.filter((a) => a.ruleName === 'Custom Thailand Zone');
    expect(fired).toHaveLength(1);
    expect(fired[0].ruleId).toBe('44444444-4444-4444-4444-444444444444');
  });
});
