// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { setLiveMapView } from '../../stores/map.ts';
import { clearCookies, fakeApi, SYSTEM_ADMIN, type Routes } from '../../test/fakeApi.ts';
import { ServerSync } from '../layout/ServerSync.tsx';
import { resetClientState } from '../layout/session.ts';
import { GisTab } from './GisTab.tsx';

const page = (items: unknown[]) => ({ items, total: items.length, limit: 200, offset: 0 });
const SHARED = { id: 'b1', label: 'Gulf Offshore', center: [9.15, 101.25], zoom: 7, shared: true };

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

function renderTab(canShare: boolean, routes: Routes = {}) {
  const calls = fakeApi({
    'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    'GET /api/v1/bookmarks': { body: page([SHARED]) },
    'GET /api/v1/gis/layers': { body: page([]) },
    'GET /api/v1/geofences': { body: page([]) },
    ...routes,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ServerSync me={SYSTEM_ADMIN} />
      <GisTab canShareBookmarks={canShare} canPromote />
    </QueryClientProvider>,
  );
  return calls;
}

const lastPost = (calls: Request[], path: string) =>
  calls.filter((r) => r.method === 'POST' && r.url.endsWith(path)).at(-1);

describe('GisTab bookmarks', () => {
  it('saves the current view as a shared bookmark', async () => {
    const calls = renderTab(true, {
      'POST /api/v1/bookmarks': { status: 201, body: { ...SHARED, id: 'b2', label: 'Rig' } },
    });
    await screen.findByText('Gulf Offshore');
    setLiveMapView({ lat: 9.123456, lon: 101.98765, zoom: 7.6 });
    fireEvent.change(screen.getByPlaceholderText(/extent name/i), { target: { value: ' Rig ' } });
    fireEvent.click(screen.getByLabelText(/share with the whole organisation/i));
    fireEvent.click(screen.getByRole('button', { name: /save view/i }));
    expect(await screen.findByText('Saved "Rig" from current map view.')).toBeTruthy();
    expect(await lastPost(calls, '/api/v1/bookmarks')!.json()).toEqual({
      label: 'Rig',
      center: [9.1235, 101.9877],
      zoom: 8,
      shared: true,
    });
  });

  it('without bookmarks:shared: no share option, shared bookmarks are read-only', async () => {
    renderTab(false);
    const row = within((await screen.findByText('Gulf Offshore')).closest('div.px-3')!);
    expect(screen.queryByLabelText(/share with/i)).toBeNull();
    expect(row.getByRole('button', { name: /focus/i })).toBeTruthy();
    expect(row.queryByRole('button', { name: /rename|delete/i })).toBeNull();
  });
});

describe('GisTab layer import', () => {
  it('stores the parsed sample shapefile through the API', async () => {
    const calls = renderTab(true, {
      'POST /api/v1/gis/layers': { status: 201, body: {} },
    });
    fireEvent.click(await screen.findByRole('button', { name: /load sample gulf corridor/i }));
    expect(await screen.findByText(/Gulf Pipeline .shp layer/)).toBeTruthy();
    const body = await lastPost(calls, '/api/v1/gis/layers')!.json();
    expect(body).toMatchObject({ kind: 'shapefile', visible_default: true });
    expect(body.geojson.features.length).toBeGreaterThan(0);
    expect(body.style).toMatchObject({ opacity: 0.9, color: '#06B6D4' });
  });

  it('shows the server reason when the import is rejected', async () => {
    renderTab(true, {
      'POST /api/v1/gis/layers': {
        status: 413,
        body: { error: { code: 'payload_too_large', message: 'x' } },
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: /load sample gulf corridor/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toBe('File too large for upload (max 2 MB).'),
    );
  });
});
