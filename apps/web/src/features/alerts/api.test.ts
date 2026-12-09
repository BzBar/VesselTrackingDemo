// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../api/client.ts';
import { alertOut as alert, fakeApi } from '../../test/fakeApi.ts';
import { ALERTS_KEY, alertsQuery, applyAlertEvent, type Alert } from './api.ts';

const cached = () => queryClient.getQueryData<Alert[]>(ALERTS_KEY);

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

describe('live alert events', () => {
  it('alert.new goes first (newest opened first)', () => {
    queryClient.setQueryData(ALERTS_KEY, [alert('a', { opened_at: '2026-12-05T00:00:00Z' })]);
    applyAlertEvent(alert('b', { opened_at: '2026-12-05T00:05:00Z' }));
    expect(cached()?.map((a) => a.id)).toEqual(['b', 'a']);
  });

  it('alert.updated replaces the alert in place', () => {
    queryClient.setQueryData(ALERTS_KEY, [alert('b'), alert('a', { opened_at: '2026-12-04' })]);
    applyAlertEvent(alert('a', { opened_at: '2026-12-04', status: 'acknowledged' }));
    expect(cached()?.map((a) => [a.id, a.status])).toEqual([
      ['b', 'open'],
      ['a', 'acknowledged'],
    ]);
  });

  it('never moves an alert back in its lifecycle (late or duplicate event)', () => {
    queryClient.setQueryData(ALERTS_KEY, [alert('a', { status: 'resolved' })]);
    applyAlertEvent(alert('a', { status: 'acknowledged' }));
    applyAlertEvent(alert('a'));
    expect(cached()?.[0].status).toBe('resolved');
  });

  it('drops malformed alerts and does nothing before the list loaded', () => {
    queryClient.setQueryData(ALERTS_KEY, []);
    for (const bad of [null, 'x', { id: 'a' }, { ...alert('a'), lat: 'NaN' }]) {
      applyAlertEvent(bad);
    }
    applyAlertEvent({ ...alert('a'), status: 'closed' });
    expect(cached()).toEqual([]);
    queryClient.clear();
    applyAlertEvent(alert('a'));
    expect(cached()).toBeUndefined();
  });
});

describe('alerts refetch', () => {
  it('adds what the socket missed but never regresses an alert the socket updated', async () => {
    queryClient.setQueryData(ALERTS_KEY, [alert('a', { status: 'acknowledged' })]);
    fakeApi({
      'GET /api/v1/alerts': {
        body: {
          items: [alert('b', { opened_at: '2026-12-05T00:09:00Z' }), alert('a')],
          total: 2,
          limit: 100,
          offset: 0,
        },
      },
    });
    const list = await queryClient.fetchQuery(alertsQuery);
    expect(list.map((a) => [a.id, a.status])).toEqual([
      ['b', 'open'],
      ['a', 'acknowledged'],
    ]);
  });
});
