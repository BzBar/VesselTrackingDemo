// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from './api/client.ts';
import { INITIAL_GEOFENCES } from './data/thailandFleetSeed.ts';
import { ALERTS_KEY } from './features/alerts/api.ts';
import { useGeofences } from './features/geofences/store.ts';
import { addManagedSource, useSources } from './features/sources/store.ts';
import { selectAsset, useSelection } from './stores/selection.ts';
import { setActiveTab, useUi } from './stores/ui.ts';
import type { ManagedApiSource } from './types/tracking.ts';
import i18n from './i18n/index.ts';
import { Root } from './Root.tsx';
import {
  alertOut,
  clearCookies,
  fakeApi,
  SYSTEM_ADMIN,
  VIEWER,
  type Reply,
  type Routes,
} from './test/fakeApi.ts';

// Leaflet needs a real canvas/layout; the map is not under test here.
vi.mock('./map/MapViewport.tsx', () => ({
  MapViewport: () => <div data-testid="map" />,
}));

const UNAUTHENTICATED: Reply = { status: 401, body: { error: { message: 'Not authenticated' } } };
const SIGNED_OUT: Routes = { 'GET /api/v1/auth/me': UNAUTHENTICATED };
const signedIn = (me: unknown): Routes => ({
  'GET /api/v1/auth/me': { body: me },
  'GET /api/v1/config/public': { body: { profile: 'development', features: {}, version: 't' } },
  'GET /api/v1/weather/wind': { status: 503, body: {} },
  'GET /api/v1/weather/marine': { body: { stations: [] } },
  'GET /api/v1/weather/radar': { body: { tileUrl: null } },
  'GET /api/v1/alerts': { body: { items: [alertOut('a1')], total: 1, limit: 100, offset: 0 } },
});

function renderRoot() {
  return render(
    <QueryClientProvider client={queryClient}>
      <Root />
    </QueryClientProvider>,
  );
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  localStorage.clear();
  await i18n.changeLanguage('en');
});

async function signIn(email: string, password: string) {
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
}

describe('Root', () => {
  it('shows only the login page when signed out, with no data fetches', async () => {
    const calls = fakeApi(SIGNED_OUT);
    renderRoot();
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeTruthy();
    expect(screen.queryByTestId('map')).toBeNull();
    expect(screen.queryByText('Live Operations')).toBeNull();
    expect(calls.map((r) => new URL(r.url).pathname)).toEqual(['/api/v1/auth/me']);
  });

  it('signs in with a CSRF token, then opens the console', async () => {
    let me: unknown = null;
    const calls = fakeApi({
      ...signedIn(VIEWER),
      'GET /api/v1/auth/me': () => (me ? { body: me } : UNAUTHENTICATED),
      'GET /api/v1/auth/csrf': { body: { csrf_token: 'pre' } },
      'POST /api/v1/auth/login': () => {
        me = VIEWER;
        return { body: VIEWER };
      },
    });
    renderRoot();
    await signIn('ops@vtc.test', 'pw');
    expect(await screen.findByTestId('map')).toBeTruthy();
    const login = calls.find((r) => r.url.endsWith('/auth/login'))!;
    expect(login.headers.get('X-CSRF-Token')).toBe('pre');
    expect(await login.json()).toEqual({ email: 'ops@vtc.test', password: 'pw' });
    expect(window.localStorage.getItem('vtc_session')).toBeNull();
  });

  it('shows a generic error on bad credentials and the wait on 429', async () => {
    let status = 401;
    fakeApi({
      ...SIGNED_OUT,
      'GET /api/v1/auth/csrf': { body: { csrf_token: 'pre' } },
      'POST /api/v1/auth/login': () => ({
        status,
        body: { error: { message: 'server text' } },
        headers: status === 429 ? { 'Retry-After': '42' } : undefined,
      }),
    });
    renderRoot();
    await signIn('ops@vtc.test', 'bad');
    expect((await screen.findByRole('alert')).textContent).toBe('Invalid email or password.');
    status = 429;
    await signIn('ops@vtc.test', 'bad');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/42 seconds/));
  });

  it('viewer sees no admin tabs and no acknowledge actions', async () => {
    fakeApi(signedIn(VIEWER));
    renderRoot();
    expect(await screen.findAllByText('Live Operations')).toBeTruthy();
    for (const label of ['Geofences & Rules', 'GIS & Basemaps', 'API Adapters', 'Users']) {
      expect(screen.queryByText(label)).toBeNull();
    }
    expect(await screen.findByText('Entered zone')).toBeTruthy(); // alerts:view lists alerts
    expect(screen.queryByText('Acknowledge')).toBeNull();
    expect(screen.queryByText('Resolve')).toBeNull();
  });

  it('auth mode none: opens the console with no login, no sign out, no users tab', async () => {
    const calls = fakeApi({
      ...signedIn(SYSTEM_ADMIN),
      'GET /api/v1/config/public': {
        body: { profile: 'local', authMode: 'none', features: {}, version: 't' },
      },
    });
    renderRoot();
    expect(await screen.findByTestId('map')).toBeTruthy();
    await waitFor(() => expect(calls.some((r) => r.url.endsWith('/config/public'))).toBe(true));
    expect(screen.queryByRole('button', { name: /sign in/i })).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull());
    expect(screen.queryByText('Users')).toBeNull();
    expect(screen.getAllByText('API Adapters').length).toBeGreaterThan(0); // other admin tabs stay
  });

  it('system admin sees every tab and can open the users screen', async () => {
    fakeApi({
      ...signedIn(SYSTEM_ADMIN),
      'GET /api/v1/users': {
        body: {
          items: [
            {
              ...SYSTEM_ADMIN,
              status: 'active',
              auth_provider: 'local',
              created_at: '',
              last_login_at: null,
            },
          ],
          total: 1,
          limit: 200,
          offset: 0,
        },
      },
    });
    renderRoot();
    for (const label of ['Geofences & Rules', 'GIS & Basemaps', 'API Adapters']) {
      expect(await screen.findByText(label)).toBeTruthy();
    }
    fireEvent.click(screen.getAllByText('Users')[0]);
    expect(await screen.findByText('ops@vtc.test')).toBeTruthy();
    expect(screen.getByRole('button', { name: /create user/i })).toBeTruthy();
  });

  it('signing out returns to the login page', async () => {
    let me: unknown = VIEWER;
    fakeApi({
      ...signedIn(VIEWER),
      'GET /api/v1/auth/me': () => (me ? { body: me } : UNAUTHENTICATED),
      'POST /api/v1/auth/logout': () => {
        me = null;
        return { status: 204 };
      },
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    });
    renderRoot();
    const signOut = await screen.findByRole('button', { name: 'Sign out' });
    // This user's client state must not survive into the next session on this browser.
    act(() => {
      setActiveTab('gis');
      selectAsset('x');
      useGeofences.setState({ geofences: INITIAL_GEOFENCES });
      addManagedSource({ id: 's1', enabled: true, tracks: [] } as unknown as ManagedApiSource);
    });
    fireEvent.click(signOut);
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeTruthy();
    expect(screen.queryByTestId('map')).toBeNull();
    expect(useUi.getState().activeTab).toBe('operations');
    expect(useSelection.getState().selectedAssetId).toBeNull();
    expect(useGeofences.getState().geofences).toEqual([]);
    expect(useSources.getState().managedApis).toEqual([]);
    expect(queryClient.getQueryData(ALERTS_KEY)).toBeUndefined(); // server state dropped
  });

  it('returns to the login page when any call gets 401', async () => {
    let expired = false;
    fakeApi({
      ...signedIn(SYSTEM_ADMIN),
      'GET /api/v1/users': () =>
        expired ? UNAUTHENTICATED : { body: { items: [], total: 0, limit: 200, offset: 0 } },
    });
    renderRoot();
    expired = true;
    fireEvent.click((await screen.findAllByText('Users'))[0]);
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeTruthy();
    expect(screen.queryByTestId('map')).toBeNull();
  });

  it('is English only: no language picker, even when the account saved Thai', async () => {
    fakeApi(signedIn({ ...VIEWER, locale: 'th' }));
    renderRoot();
    expect(await screen.findByRole('button', { name: 'Live Operations' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Language' })).toBeNull();
  });

  it('has no language picker on the login page', async () => {
    fakeApi(SIGNED_OUT);
    renderRoot();
    expect(await screen.findByRole('button', { name: /sign in/i })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Language' })).toBeNull();
  });
});
