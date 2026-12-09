// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { clearCookies, fakeApi, SYSTEM_ADMIN } from '../../test/fakeApi.ts';
import { ServerSync } from '../layout/ServerSync.tsx';
import { resetClientState } from '../layout/session.ts';
import { SourcesTab } from './SourcesTab.tsx';
import { useSources } from './store.ts';

const ID = '22222222-2222-2222-2222-222222222222';
const TOKEN = 'very-secret-token';
const page = (items: unknown[]) => ({ items, total: items.length, limit: 200, offset: 0 });
const row = (enabled: boolean) => ({
  id: ID,
  alias: 'Fleet AIS',
  adapter_kind: 'custom_json',
  domain: 'vessel',
  endpoint_url: 'https://ais.example.test/v1/tracks',
  config: {},
  has_secret: true,
  enabled,
  priority: 0,
  poll_interval_s: null,
  last_ok_at: null,
  last_error: null,
  attribution: null as { text: string; url: string } | null,
});
const TRACK = {
  source_id: ID,
  domain: 'vessel',
  identifier: '567000001',
  ts: '',
  lat: 9,
  lon: 101,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
  resetClientState();
});

function renderTab(testStatus = 200, kind: 'custom' | 'aisstream' = 'custom') {
  let stored: ReturnType<typeof row> | null = null;
  const calls = fakeApi({
    'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
    'GET /api/v1/sources': () => ({ body: page(stored ? [stored] : []) }),
    'POST /api/v1/sources': () => {
      stored = row(false);
      return { status: 201, body: stored };
    },
    [`POST /api/v1/sources/${ID}/test`]: {
      status: testStatus,
      body:
        testStatus === 200
          ? { ok: true, adapterType: 'custom_json', count: 1, sample: [TRACK] }
          : { error: { code: 'upstream_timeout', message: 'Upstream timed out' } },
    },
    [`POST /api/v1/sources/${ID}/toggle`]: () => {
      stored = row(true);
      return { body: stored };
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ServerSync me={SYSTEM_ADMIN} />
      <SourcesTab />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'Fleet AIS' } });
  if (kind === 'aisstream') {
    fireEvent.change(screen.getByLabelText('Source type'), { target: { value: kind } });
    expect(screen.queryByLabelText('Endpoint URL')).toBeNull();
  } else {
    fireEvent.change(screen.getByLabelText('Endpoint URL'), {
      target: { value: 'https://ais.example.test/v1/tracks' },
    });
  }
  fireEvent.change(
    screen.getByLabelText(kind === 'aisstream' ? 'aisstream.io API key' : 'API token'),
    {
      target: { value: TOKEN },
    },
  );
  fireEvent.click(screen.getByRole('button', { name: /add to manage apis/i }));
  return calls;
}

describe('SourcesTab add', () => {
  it('creates the real source with a write-only token, tests it, then enables it', async () => {
    const calls = renderTab();
    expect(await screen.findByText(/Added "Fleet AIS" to Manage APIs \(1 track/)).toBeTruthy();
    const posts = calls.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname);
    expect(posts).toEqual([
      '/api/v1/sources',
      `/api/v1/sources/${ID}/test`,
      `/api/v1/sources/${ID}/toggle`,
    ]);
    expect(await calls.find((r) => r.method === 'POST')!.json()).toMatchObject({
      alias: 'Fleet AIS',
      enabled: false,
      secret: TOKEN,
    });
    await waitFor(() => expect(screen.getByText(/token stored/)).toBeTruthy());
    expect((screen.getByLabelText('API token') as HTMLInputElement).value).toBe('');
    expect(document.body.textContent).not.toContain(TOKEN);
    expect(useSources.getState().managedApis[0].tracks).toHaveLength(1); // map shows its tracks
    expect(calls.filter((r) => r.url.endsWith('/test'))).toHaveLength(1); // sample reused
  });

  it('adds an aisstream.io source with a key and no URL', async () => {
    const calls = renderTab(200, 'aisstream');
    expect(await screen.findByText(/Added "Fleet AIS" to Manage APIs/)).toBeTruthy();
    expect(await calls.find((r) => r.method === 'POST')!.json()).toMatchObject({
      adapter_kind: 'aisstream',
      domain: 'vessel',
      endpoint_url: null,
      secret: TOKEN,
    });
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('keeps a source whose test fails, disabled, and says why', async () => {
    const calls = renderTab(504);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Saved "Fleet AIS" as disabled: the test failed. Upstream timed out',
    );
    expect(calls.some((r) => r.url.endsWith('/toggle'))).toBe(false);
  });
});

describe('SourcesTab free feeds', () => {
  it('credits the provider of a free feed with a link', async () => {
    const attribution = { text: 'The OpenSky Network', url: 'https://opensky-network.org' };
    fakeApi({
      'GET /api/v1/sources': {
        body: page([{ ...row(false), adapter_kind: 'opensky', domain: 'helicopter', attribution }]),
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ServerSync me={SYSTEM_ADMIN} />
        <SourcesTab />
      </QueryClientProvider>,
    );
    const link = await screen.findByRole('link', { name: 'The OpenSky Network' });
    expect(link.getAttribute('href')).toBe('https://opensky-network.org');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('SourcesTab SIMS source (DL-05)', () => {
  const simsRow = (over: Record<string, unknown> = {}) => ({
    ...row(false),
    alias: 'SIMS',
    adapter_kind: 'sims_json',
    endpoint_url: 'https://sims.example.test/vessels',
    config: { auth_mode: 'oauth2_browser', client_id: 'cid' },
    has_secret: false,
    oauth_connected: false,
    ...over,
  });
  const mount = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ServerSync me={SYSTEM_ADMIN} />
        <SourcesTab />
      </QueryClientProvider>,
    );

  it('saves a browser-login source with its OAuth config and waits for Connect', async () => {
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/sources': { body: page([]) },
      'POST /api/v1/sources': { status: 201, body: simsRow() },
    });
    mount();
    fireEvent.change(screen.getByLabelText('Source type'), { target: { value: 'sims_json' } });
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'SIMS' } });
    fireEvent.change(screen.getByLabelText('Endpoint URL'), {
      target: { value: 'https://sims.example.test/vessels' },
    });
    fireEvent.change(screen.getByLabelText('Login'), { target: { value: 'oauth2_browser' } });
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'cid' } });
    fireEvent.change(screen.getByLabelText('Authorize URL'), {
      target: { value: 'https://idp.example.test/authorize' },
    });
    fireEvent.change(screen.getByLabelText('Token URL'), {
      target: { value: 'https://idp.example.test/token' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add to manage apis/i }));
    expect(await screen.findByText(/Press Connect in Manage APIs/)).toBeTruthy();
    const posts = calls.filter((r) => r.method === 'POST');
    expect(posts).toHaveLength(1); // no test and no enable before the sign-in
    expect(await posts[0].json()).toMatchObject({
      adapter_kind: 'sims_json',
      domain: 'vessel',
      enabled: false,
      poll_interval_s: 3,
      config: {
        time_mode: 'wallclock_utc',
        auth_mode: 'oauth2_browser',
        client_id: 'cid',
        authorize_url: 'https://idp.example.test/authorize',
        token_url: 'https://idp.example.test/token',
      },
    });
  });

  it('offers Base Station Health with the SIMS login fields and a 60 s default poll', async () => {
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/sources': { body: page([]) },
      'POST /api/v1/sources': {
        status: 201,
        body: simsRow({
          adapter_kind: 'base_station_health',
          config: { auth_mode: 'oauth2_browser' },
        }),
      },
    });
    mount();
    fireEvent.change(screen.getByLabelText('Source type'), {
      target: { value: 'base_station_health' },
    });
    expect(screen.getByLabelText('Login')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Alias'), { target: { value: 'Stations' } });
    fireEvent.change(screen.getByLabelText('Endpoint URL'), {
      target: { value: 'https://sims.example.test/stations' },
    });
    fireEvent.change(screen.getByLabelText('Login'), { target: { value: 'oauth2_browser' } });
    fireEvent.change(screen.getByLabelText('Client ID'), { target: { value: 'cid' } });
    fireEvent.change(screen.getByLabelText('Token URL'), {
      target: { value: 'https://idp.example.test/token' },
    });
    fireEvent.change(screen.getByLabelText('Authorize URL'), {
      target: { value: 'https://idp.example.test/authorize' },
    });
    fireEvent.click(screen.getByRole('button', { name: /add to manage apis/i }));
    await screen.findByText(/Press Connect in Manage APIs/);
    const post = calls.find((r) => r.method === 'POST' && r.url.endsWith('/sources'));
    expect(await post?.json()).toMatchObject({
      adapter_kind: 'base_station_health',
      domain: 'vessel',
      poll_interval_s: 60,
    });
  });

  it('shows connected / needs-reconnect and starts the sign-in from Connect', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, origin: 'http://127.0.0.1:8000', assign });
    fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/sources': {
        body: page([
          simsRow(),
          simsRow({
            id: '33333333-3333-3333-3333-333333333333',
            alias: 'SIMS 2',
            oauth_connected: true,
            last_error: 'FeedError: needs_reconnect',
          }),
        ]),
      },
    });
    mount();
    expect(await screen.findByText('Not connected')).toBeTruthy();
    expect(screen.getByText(/^Needs reconnect/)).toBeTruthy();
    expect(screen.getAllByText(`http://127.0.0.1:8000/api/v1/sources/oauth/callback`)).toHaveLength(
      2,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(assign).toHaveBeenCalledWith(`/api/v1/sources/${ID}/oauth/start`);
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeTruthy();
  });
});
