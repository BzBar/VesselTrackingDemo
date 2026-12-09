// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ME_KEY, queryClient } from '../../api/client.ts';
import { trackStore } from '../../stores/tracks.ts';
import { alertOut, VIEWER } from '../../test/fakeApi.ts';
import { ALERTS_KEY } from '../alerts/api.ts';
import { resetClientState } from '../layout/session.ts';
import { clampBbox, connectLive } from './live.ts';

// Stand-in for the browser WebSocket: tests drive open / message / close by hand.
class FakeSocket {
  static all: FakeSocket[] = [];
  static readonly OPEN = 1;
  readyState = 0;
  sent: unknown[] = [];
  closedWith: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close(code = 1000) {
    this.closedWith = code;
    this.readyState = 3;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}
const last = () => FakeSocket.all.at(-1)!;
const GULF: [number, number, number, number] = [99, 6, 104, 14];
const raw = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  domain: 'vessel',
  identifier: id.split(':')[1],
  source_id: 'src-1',
  ts: 1767225600000,
  lat: 10,
  lon: 101,
  speed_kts: 12.5,
  heading_deg: null,
  altitude_ft: null,
  callsign: null,
  name: 'PSV One',
  nav_status: null,
  destination: null,
  vessel_type: null,
  stale: false,
  ...over,
});
const ids = () => trackStore.getState().assets.map((a) => a.id);

let live: ReturnType<typeof connectLive>;
beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  live = connectLive();
  live.setBbox(GULF);
  last().open();
});
afterEach(() => {
  live.close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  queryClient.clear();
  resetClientState();
});

describe('live tracks socket', () => {
  it('connects same-origin and subscribes with the map bbox once open', () => {
    expect(last().url).toBe(`ws://${location.host}/api/v1/ws`);
    expect(last().sent).toEqual([{ type: 'subscribe', bbox: GULF }]);
  });

  it('applies snapshot, delta upserts, stale and removed', () => {
    last().receive({
      type: 'tracks.snapshot',
      tracks: [raw('vessel:1'), raw('vessel:2'), raw('vessel:3')],
      removed: [],
      truncated: false,
    });
    last().receive({
      type: 'tracks.delta',
      ts: 1,
      upserts: [raw('vessel:1', { lat: 11 }), raw('vessel:4')],
      stale: ['vessel:2'],
      removed: ['vessel:3'],
    });
    const { assets } = trackStore.getState();
    expect(assets.map((a) => [a.id, a.lat, a.stale])).toEqual([
      ['vessel:1', 11, false],
      ['vessel:2', 10, true],
      ['vessel:4', 10, false],
    ]);
    expect(assets[0]).toMatchObject({ name: 'PSV One', callsign: '1', sourceAdapter: 'src-1' });
    expect(assets[0]).toMatchObject({ speedKts: 12.5, headingDeg: 0, ts: 1767225600000 });
  });

  it('keeps the AIS ship type code of a vessel', () => {
    last().receive({
      type: 'tracks.snapshot',
      tracks: [raw('vessel:a', { vessel_type: 70 }), raw('vessel:b')],
      removed: [],
    });
    expect(trackStore.getState().assets.map((a) => a.vesselType)).toEqual([70, undefined]);
  });

  it('carries the old_data flag as oldData', () => {
    last().receive({
      type: 'tracks.snapshot',
      tracks: [raw('vessel:a', { old_data: true }), raw('vessel:b')],
      removed: [],
    });
    expect(trackStore.getState().assets.map((a) => a.oldData)).toEqual([true, false]);
  });

  it('drops malformed tracks and frames', () => {
    last().onmessage?.({ data: '{not json' });
    last().receive({
      type: 'tracks.snapshot',
      tracks: [
        raw('vessel:ok', { speed_kts: 'fast', heading_deg: Infinity }),
        raw('vessel:a', { lat: '10' }),
        raw('vessel:b', { lat: 91 }),
        raw('vessel:c', { domain: 'tank' }),
        raw('vessel:d', { lon: null }),
        null,
        'x',
      ],
      removed: [],
    });
    last().receive({ type: 'tracks.delta', upserts: 'x', stale: [1, null], removed: {} });
    expect(ids()).toEqual(['vessel:ok']);
    expect(trackStore.getState().assets[0]).toMatchObject({ speedKts: 0, headingDeg: 0 });
  });

  it('resubscribes once per burst of map moves, clamped to 60 degrees a side', () => {
    live.setBbox([90, 0, 100, 10]);
    live.setBbox([-200, -89, 200, 89]);
    vi.advanceTimersByTime(499);
    expect(last().sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(last().sent.at(-1)).toEqual({ type: 'subscribe', bbox: [-30, -30, 30, 30] });
    live.setBbox([-200, -89, 200, 89]); // same box: no new subscribe
    vi.advanceTimersByTime(500);
    expect(last().sent).toHaveLength(2);
  });

  it('reconnects with growing backoff and re-subscribes', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1);
    last().drop(1013);
    vi.advanceTimersByTime(999);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    last().drop(1006); // API down: the handshake fails
    vi.advanceTimersByTime(1999);
    expect(FakeSocket.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    last().open();
    expect(last().sent).toEqual([{ type: 'subscribe', bbox: GULF }]);
    last().receive({ type: 'tracks.snapshot', tracks: [raw('vessel:1')], removed: [] });
    last().drop(1008); // a snapshot resets the backoff
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(4);
  });

  it('4401: signs out and stops', () => {
    queryClient.setQueryData(ME_KEY, VIEWER);
    last().drop(4401);
    expect(queryClient.getQueryData(ME_KEY)).toBeNull();
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('4403: rechecks permissions and keeps retrying', () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    last().drop(4403);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ME_KEY });
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('applies nothing after sign-out, and close() stops reconnecting', () => {
    const socket = last();
    resetClientState();
    socket.receive({ type: 'tracks.snapshot', tracks: [raw('vessel:1')], removed: [] });
    expect(ids()).toEqual([]);
    expect(socket.closedWith).toBe(1000);
    socket.drop(1000);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('merges alert.new and alert.updated into the alert list', () => {
    queryClient.setQueryData(ALERTS_KEY, []);
    last().receive({ type: 'alert.new', alert: alertOut('a') });
    last().receive({ type: 'alert.updated', alert: alertOut('a', { status: 'acknowledged' }) });
    expect(queryClient.getQueryData(ALERTS_KEY)).toEqual([
      alertOut('a', { status: 'acknowledged' }),
    ]);
  });
  it('refetches alerts on the first snapshot of each connection (missed while down)', () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const snap = { type: 'tracks.snapshot', tracks: [], removed: [] };
    last().receive(snap);
    last().receive(snap); // a bbox change: same connection
    expect(invalidate.mock.calls.filter(([f]) => f?.queryKey === ALERTS_KEY)).toHaveLength(1);
    last().drop(1012);
    vi.advanceTimersByTime(1000);
    last().open();
    last().receive(snap);
    expect(invalidate.mock.calls.filter(([f]) => f?.queryKey === ALERTS_KEY)).toHaveLength(2);
  });

  it('rechecks the session after two refused handshakes in a row (HTTP 403 shows as 1006)', () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    vi.spyOn(Math, 'random').mockReturnValue(1);
    last().drop(1006); // was open: a plain drop
    vi.advanceTimersByTime(1000);
    last().drop(1006);
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ME_KEY });
    vi.advanceTimersByTime(2000);
    last().drop(1006);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ME_KEY });
  });
});

describe('clampBbox', () => {
  it('keeps small boxes and clamps to the GEO limits', () => {
    expect(clampBbox(99, 6, 104, 14)).toEqual([99, 6, 104, 14]);
    expect(clampBbox(150, 80, 190, 89)).toEqual([150, 80, 180, 85]);
  });
});
