// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY, queryClient } from '../../api/client.ts';
import { useMapStore } from '../../stores/map.ts';
import { clearCookies, fakeApi, ME, SYSTEM_ADMIN, type Routes } from '../../test/fakeApi.ts';
import { resetClientState } from '../layout/session.ts';
import { BasemapAdmin, BasemapPicker } from './BasemapsSection.tsx';
import { type Basemap, chooseBasemap, resolveBasemap, restoreBasemapChoice } from './basemaps.ts';

const page = (items: unknown[]) => ({ items, total: items.length, limit: 200, offset: 0 });
const bm = (id: string, over: Partial<Basemap> = {}): Basemap => ({
  id,
  label: id.toUpperCase(),
  kind: 'xyz',
  url: `https://${id}.test/{z}/{x}/{y}.png`,
  attribution: '',
  is_default: false,
  theme: null,
  ...over,
});
const LIGHT = bm('light', { is_default: true, theme: 'light' });
const ANY = bm('any', { is_default: true });
const OSM = bm('osm');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
  localStorage.clear();
});

describe('resolveBasemap', () => {
  it("prefers the user's choice, then the theme default, then the any default, then the first", () => {
    const list = [OSM, LIGHT, ANY];
    expect(resolveBasemap(list, 'osm', false)).toBe(OSM);
    expect(resolveBasemap(list, null, false)).toBe(LIGHT);
    expect(resolveBasemap(list, null, true)).toBe(ANY);
    expect(resolveBasemap(list, 'deleted', true)).toBe(ANY);
    expect(resolveBasemap([OSM, bm('x')], null, true)).toBe(OSM);
    expect(resolveBasemap([], null, true)).toBeUndefined();
  });
});

describe('basemap choice per user', () => {
  it('persists per user id and clears on sign-out', () => {
    queryClient.setQueryData(ME_KEY, SYSTEM_ADMIN);
    chooseBasemap('osm');
    expect(useMapStore.getState().basemapId).toBe('osm');
    resetClientState(); // sign-out
    expect(useMapStore.getState().basemapId).toBeNull();
    restoreBasemapChoice('someone-else');
    expect(useMapStore.getState().basemapId).toBeNull();
    restoreBasemapChoice(ME.id); // same user, next page load
    expect(useMapStore.getState().basemapId).toBe('osm');
    chooseBasemap(null);
    restoreBasemapChoice(ME.id);
    expect(useMapStore.getState().basemapId).toBeNull();
  });
});

function renderWith(ui: React.ReactNode, routes: Routes = {}) {
  queryClient.setQueryData(ME_KEY, SYSTEM_ADMIN);
  const calls = fakeApi({
    'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    'GET /api/v1/basemaps': { body: page([LIGHT, OSM]) },
    ...routes,
  });
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
  return calls;
}

describe('BasemapPicker', () => {
  it('lists the API basemaps and persists the pick', async () => {
    renderWith(<BasemapPicker />);
    const select = await screen.findByRole('combobox', { name: /basemap/i });
    await screen.findByRole('option', { name: 'OSM' });
    fireEvent.change(select, { target: { value: 'osm' } });
    expect(useMapStore.getState().basemapId).toBe('osm');
    resetClientState();
    restoreBasemapChoice(ME.id);
    expect(useMapStore.getState().basemapId).toBe('osm');
  });
});

describe('BasemapAdmin', () => {
  it('creates a basemap', async () => {
    const calls = renderWith(<BasemapAdmin />, {
      'POST /api/v1/basemaps': { status: 201, body: bm('new', { label: 'Ocean' }) },
    });
    await screen.findByText('OSM');
    fireEvent.change(screen.getByLabelText(/^label/i), { target: { value: ' Ocean ' } });
    fireEvent.change(screen.getByLabelText(/^type/i), { target: { value: 'arcgis_mapserver' } });
    fireEvent.change(screen.getByLabelText(/^url/i), {
      target: { value: 'https://gis.test/arcgis/rest/services/Ocean/MapServer' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add basemap/i }));
    await waitFor(() => expect(calls.some((r) => r.method === 'POST')).toBe(true));
    const post = calls.find((r) => r.method === 'POST')!;
    expect(await post.json()).toEqual({
      label: 'Ocean',
      kind: 'arcgis_mapserver',
      url: 'https://gis.test/arcgis/rest/services/Ocean/MapServer',
      attribution: '',
      is_default: false,
      theme: null,
    });
  });

  it('shows the server 422 message and rolls back', async () => {
    renderWith(<BasemapAdmin />, {
      'POST /api/v1/basemaps': {
        status: 422,
        body: { error: { message: 'url: must be an ArcGIS .../MapServer URL' } },
      },
    });
    await screen.findByText('OSM');
    fireEvent.change(screen.getByLabelText(/^label/i), { target: { value: 'Bad' } });
    fireEvent.change(screen.getByLabelText(/^url/i), { target: { value: 'https://x.test/a' } });
    fireEvent.click(screen.getByRole('button', { name: /add basemap/i }));
    expect((await screen.findByRole('alert')).textContent).toContain('MapServer URL');
    await waitFor(() => expect(screen.queryByText('Bad')).toBeNull());
  });

  it('sets a default and deletes', async () => {
    const calls = renderWith(<BasemapAdmin />, {
      'PUT /api/v1/basemaps/osm': { body: { ...OSM, is_default: true } },
      'DELETE /api/v1/basemaps/light': { status: 204 },
    });
    await screen.findByText('OSM');
    fireEvent.click(screen.getByRole('button', { name: 'Make OSM the default' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete LIGHT' }));
    await waitFor(() => expect(calls.some((r) => r.method === 'DELETE')).toBe(true));
    const put = calls.find((r) => r.method === 'PUT')!;
    expect(await put.json()).toMatchObject({ label: 'OSM', is_default: true });
  });
});
