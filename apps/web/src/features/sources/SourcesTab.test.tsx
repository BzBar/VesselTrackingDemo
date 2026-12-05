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

function renderTab(testStatus = 200) {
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
  fireEvent.change(screen.getByLabelText('Endpoint URL'), {
    target: { value: 'https://ais.example.test/v1/tracks' },
  });
  fireEvent.change(screen.getByLabelText('API token'), { target: { value: TOKEN } });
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
