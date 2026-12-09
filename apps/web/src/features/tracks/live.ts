import { useEffect } from 'react';
import { ME_KEY, queryClient, signOut } from '../../api/client.ts';
import { useMap } from '../../map/context.ts';
import { applyTracks, setLink } from '../../stores/tracks.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { apiUrl } from '../../utils/api.ts';
import { ALERTS_KEY, applyAlertEvent } from '../alerts/api.ts';
import { sessionGuard } from '../layout/session.ts';

// Live tracks and alerts over /api/v1/ws (protocol: vtc_api.tracks docstring). Cookie auth, so the
// socket needs no token. Tracks go to the track store, alert.* events into the alert list cache.
export type BBox = [number, number, number, number]; // west, south, east, north

const MAX_SPAN_DEG = 60; // server limit per bbox side
const GEO_MAX_LAT = 85; // Redis GEO limit is 85.05
const DEBOUNCE_MS = 500;
const BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

const liveUrl = () => new URL(apiUrl('/api/v1/ws'), location.href).href.replace(/^http/, 'ws');

function clampSide(lo: number, hi: number, limit: number): [number, number] {
  [lo, hi] = [Math.max(-limit, lo), Math.min(limit, hi)];
  if (hi - lo <= MAX_SPAN_DEG) return [lo, hi];
  const mid = (lo + hi) / 2; // zoomed far out: the centre 60 degrees
  return [mid - MAX_SPAN_DEG / 2, mid + MAX_SPAN_DEG / 2];
}

export function clampBbox(w: number, s: number, e: number, n: number): BBox {
  const [west, east] = clampSide(w, e, 180);
  const [south, north] = clampSide(s, n, GEO_MAX_LAT);
  return [west, south, east, north];
}

// Server frames are parsed defensively: a bad field drops the track, a bad optional number is 0.
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const idList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function toAsset(raw: unknown): TrackAsset | null {
  const t = (raw ?? {}) as Record<string, unknown>;
  const [lat, lon] = [num(t.lat), num(t.lon)];
  const domain = t.domain;
  if (!str(t.id) || !str(t.identifier) || (domain !== 'vessel' && domain !== 'helicopter'))
    return null;
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const identifier = str(t.identifier);
  const callsign = str(t.callsign) || identifier;
  return {
    id: str(t.id),
    domain,
    identifier,
    callsign,
    name: str(t.name) || callsign,
    lat,
    lon,
    speedKts: Math.max(0, num(t.speed_kts) ?? 0),
    headingDeg: num(t.heading_deg) ?? 0,
    altitudeFt: Math.max(0, num(t.altitude_ft) ?? 0),
    navStatus: str(t.nav_status),
    destination: str(t.destination),
    vesselType: num(t.vessel_type) ?? undefined,
    sourceAdapter: str(t.source_id),
    ts: num(t.ts) ?? undefined,
    stale: t.stale === true,
    oldData: t.old_data === true,
    trail: [],
  };
}
const toAssets = (v: unknown) =>
  (Array.isArray(v) ? v : []).map(toAsset).filter((t): t is TrackAsset => t !== null);

// Applies one frame; true for a snapshot (the subscription works: backoff resets).
function handle(data: unknown): boolean {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(String(data)) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (msg?.type === 'tracks.snapshot') {
    applyTracks(toAssets(msg.tracks), [], [], true);
    return true;
  }
  if (msg?.type === 'tracks.delta')
    applyTracks(toAssets(msg.upserts), idList(msg.stale), idList(msg.removed));
  else if (msg?.type === 'alert.new' || msg?.type === 'alert.updated') applyAlertEvent(msg.alert);
  return false;
}

// One socket for this session, reconnecting with exponential backoff and jitter. 4401 = signed
// out (same as an HTTP 401); 4403 = a permission went away (refetch `me`); any other close
// (1008 rate, 1013 too slow, API restart) retries; two refused handshakes in a row refetch `me`
// too (a 401 there signs out). Nothing is applied once the session changed.
export function connectLive(url = liveUrl()) {
  const current = sessionGuard();
  let ws: WebSocket | null = null;
  let bbox: BBox | null = null;
  let sent = '';
  let attempt = 0;
  let refused = 0; // closes in a row that never opened
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let debounce: ReturnType<typeof setTimeout> | undefined;

  const subscribe = () => {
    const text = JSON.stringify({ type: 'subscribe', bbox });
    if (bbox && ws?.readyState === WebSocket.OPEN && text !== sent) {
      ws.send(text);
      sent = text;
    }
  };
  const stop = () => {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(debounce);
    ws?.close(1000);
    ws = null;
  };
  const open = () => {
    const sock = new WebSocket(url);
    ws = sock;
    sent = '';
    let synced = false;
    let didOpen = false;
    sock.onopen = () => {
      didOpen = true;
      refused = 0;
      setLink('live');
      subscribe();
    };
    sock.onmessage = (e) => {
      if (!current()) return stop();
      if (!handle(e.data) || synced) return;
      // First snapshot of this connection: alerts raised while it was down were never pushed.
      synced = true;
      attempt = 0;
      void queryClient.invalidateQueries({ queryKey: ALERTS_KEY });
    };
    sock.onclose = (e) => {
      if (stopped || ws !== sock) return;
      ws = null;
      setLink('offline');
      if (e.code === 4401) {
        stop();
        signOut();
        return;
      }
      // 4403, or a refused handshake (HTTP 403 shows as 1006): /me says if the session is gone.
      if (!didOpen) refused++;
      if (e.code === 4403 || refused >= 2) void queryClient.invalidateQueries({ queryKey: ME_KEY });
      const wait = Math.min(MAX_BACKOFF_MS, BACKOFF_MS * 2 ** attempt++);
      retry = setTimeout(open, wait / 2 + (Math.random() * wait) / 2);
    };
  };
  open();

  return {
    setBbox(next: BBox) {
      bbox = clampBbox(...next);
      if (!sent) return subscribe(); // first box: right away (or on open)
      clearTimeout(debounce);
      debounce = setTimeout(subscribe, DEBOUNCE_MS);
    },
    close: stop,
  };
}

// Mounted by the map: subscribes to what is on screen, closes on unmount (sign-out unmounts App).
export function LiveFeed() {
  const map = useMap();
  useEffect(() => {
    const live = connectLive();
    const update = () => {
      const b = map.wrapLatLngBounds(map.getBounds());
      live.setBbox([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
    };
    update();
    map.on('moveend', update);
    return () => {
      map.off('moveend', update);
      live.close();
    };
  }, [map]);
  return null;
}
