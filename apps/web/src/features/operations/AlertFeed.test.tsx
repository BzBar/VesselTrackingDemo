// @vitest-environment jsdom
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { alertOut, clearCookies, fakeApi } from '../../test/fakeApi.ts';
import { ALERTS_KEY, type Alert } from '../alerts/api.ts';
import { AlertFeed } from './AlertFeed.tsx';

const page = (items: Alert[]) => ({ body: { items, total: items.length, limit: 100, offset: 0 } });
const status = () => queryClient.getQueryData<Alert[]>(ALERTS_KEY)?.map((a) => a.status);

function renderFeed(canHandleAlerts: boolean) {
  render(
    <QueryClientProvider client={queryClient}>
      <AlertFeed canHandleAlerts={canHandleAlerts} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearCookies();
  queryClient.clear();
});

describe('AlertFeed', () => {
  it('lists server alerts with state badges; viewers get no actions', async () => {
    fakeApi({
      'GET /api/v1/alerts': page([alertOut('a'), alertOut('b', { status: 'acknowledged' })]),
    });
    renderFeed(false);
    expect(await screen.findByText('Acknowledged')).toBeTruthy();
    expect(screen.getByText('Open')).toBeTruthy();
    expect(screen.getByText('Spatial Alert Feed (1 open)')).toBeTruthy();
    expect(screen.getAllByRole('listitem')).toHaveLength(2); // one row per alert (E2E selector)
    expect(screen.queryByText('Acknowledge')).toBeNull();
    expect(screen.queryByText('Resolve')).toBeNull();
  });

  it('acknowledge shows at once and rolls back with the error when the API refuses', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const calls = fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/alerts': page([alertOut('a')]),
      'POST /api/v1/alerts/a/ack': {
        status: 409,
        body: { error: { message: 'Alert is resolved' } },
      },
    });
    const fetchMock = vi.mocked(fetch);
    const real = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (input instanceof Request && input.method === 'POST') await gate;
      return real(input, init);
    });
    renderFeed(true);
    fireEvent.click(await screen.findByText('Acknowledge'));
    await waitFor(() => expect(status()).toEqual(['acknowledged'])); // optimistic
    release();
    expect((await screen.findByRole('alert')).textContent).toBe('Alert is resolved');
    await waitFor(() => expect(status()).toEqual(['open']));
    expect(calls.some((r) => r.method === 'POST' && r.url.endsWith('/alerts/a/ack'))).toBe(true);
  });

  it('resolve posts and keeps the server answer', async () => {
    let resolved = false;
    fakeApi({
      'GET /api/v1/auth/csrf': { body: { csrf_token: 't' } },
      'GET /api/v1/alerts': () => page([alertOut('a', resolved ? { status: 'resolved' } : {})]),
      'POST /api/v1/alerts/a/resolve': () => {
        resolved = true;
        return { body: alertOut('a', { status: 'resolved' }) };
      },
    });
    renderFeed(true);
    fireEvent.click(await screen.findByText('Resolve'));
    expect(await screen.findByText('Resolved')).toBeTruthy();
    await waitFor(() => expect(status()).toEqual(['resolved']));
    expect(screen.queryByText('Resolve')).toBeNull();
  });
});
