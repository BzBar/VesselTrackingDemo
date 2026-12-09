// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { INITIAL_GEOFENCES } from '../../data/thailandFleetSeed.ts';
import { useUi } from '../../stores/ui.ts';
import { clearCookies, fakeApi, type Routes } from '../../test/fakeApi.ts';
import { resetClientState } from '../layout/session.ts';
import { GeofencesTab } from './GeofencesTab.tsx';

const zone = { ...INITIAL_GEOFENCES[0], id: '11111111-1111-1111-1111-111111111111', enabled: true };
const list = { items: [zone], total: 1, limit: 200, offset: 0 };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

function renderTab(canManage: boolean, routes: Routes = {}) {
  const calls = fakeApi({
    'GET /api/v1/geofences': { body: list },
    'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    ...routes,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <GeofencesTab canManage={canManage} />
    </QueryClientProvider>,
  );
  return calls;
}

describe('GeofencesTab', () => {
  it('names the fleets a rule targets', async () => {
    const fleets = [
      { id: 'f1', name: 'Offshore supply', mmsis: [] },
      { id: 'f2', name: 'Crew boats', mmsis: [] },
    ];
    renderTab(true, {
      'GET /api/v1/geofences': {
        body: { ...list, items: [{ ...zone, targetMode: 'by_group', targetValues: ['f1', 'f2'] }] },
      },
      'GET /api/v1/fleets': { body: { items: fleets } },
    });
    expect(await screen.findByText('Target: Fleet: Offshore supply, Crew boats')).toBeTruthy();
  });

  it('hides draw, edit and delete without geofences:manage', async () => {
    renderTab(false);
    expect(await screen.findByText(zone.name)).toBeTruthy();
    for (const name of [/new geofence/i, /draw circle/i, /edit rule/i, /delete/i]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect((screen.getByRole('button', { name: 'Active' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('offers no actions on a row without a server id', async () => {
    renderTab(true, {
      'GET /api/v1/geofences': { body: { ...list, items: [{ ...zone, id: 'gf-draft' }] } },
    });
    expect(await screen.findByText(zone.name)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /edit rule|delete/i })).toBeNull();
    expect((screen.getByRole('button', { name: 'Active' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('draw buttons go through selectTool', async () => {
    renderTab(true);
    fireEvent.click(await screen.findByRole('button', { name: /draw circle/i }));
    expect(useUi.getState()).toMatchObject({ toolMode: 'draw_circle', toolSession: 1 });
  });

  it('toggles optimistically and rolls back with a readable error on 500', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    renderTab(true, {
      [`PUT /api/v1/geofences/${zone.id}`]: { status: 500, body: { error: { message: 'boom' } } },
    });
    const fetchMock = vi.mocked(fetch);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (input instanceof Request && input.method === 'PUT') await gate;
      return real(input, init);
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Active' }));
    expect(await screen.findByRole('button', { name: 'Paused' })).toBeTruthy();
    release();
    expect((await screen.findByRole('alert')).textContent).toBe('Server error. Try again later.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Active' })).toBeTruthy());
  });
});
