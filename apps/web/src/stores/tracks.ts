import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { TrackAsset } from '../types/tracking.ts';

interface TrackState {
  // Live positions from the server (features/tracks/live.ts): replaced on every message. Only the
  // map and the inspector subscribe to this.
  assets: TrackAsset[];
  // Same assets with the positions they had when the set of tracks last changed. A position
  // update never replaces it, so lists (drawer roster, rule targets) do not re-render per message.
  roster: TrackAsset[];
  // WebSocket state for the top-bar status pill.
  link: 'connecting' | 'live' | 'offline';
}

const TRAIL_POINTS = 15;
const TRAIL_STEP_MS = 10_000; // one dot per 10 s of report time: 5 minutes back
const initial = (): TrackState => ({ assets: [], roster: [], link: 'connecting' });

// Vanilla store: the socket writes here outside React; components read it through narrow selectors.
export const trackStore = createStore<TrackState>()(initial);
export const useTracks = <T>(selector: (s: TrackState) => T): T => useStore(trackStore, selector);
export const resetTracks = () => trackStore.setState(initial(), true);

export const setLink = (link: TrackState['link']) => trackStore.setState({ link });

export const getLiveAsset = (id: string) => trackStore.getState().assets.find((a) => a.id === id);

// The trail is this browser's (seedTrails fills it from the server): a point per 10 s of report
// time, 15 at most (2.5 minutes).
function withTrail(next: TrackAsset, prev: TrackAsset | undefined): TrackAsset {
  const trail = prev?.trail ?? [];
  const ts = next.ts ?? Date.now();
  const due = prev?.trailTs === undefined || ts - prev.trailTs >= TRAIL_STEP_MS;
  return {
    ...next,
    trail: due ? [...trail, [next.lat, next.lon] as [number, number]].slice(-TRAIL_POINTS) : trail,
    trailTs: due ? ts : prev?.trailTs,
  };
}

export interface TrailSample {
  ts: number;
  lat: number;
  lon: number;
}

// Server samples (GET /tracks/trails, newest first) replace a trail that has fewer points.
export function seedTrails(trails: Record<string, TrailSample[]>) {
  trackStore.setState((s) => {
    let changed = false;
    const assets = s.assets.map((a) => {
      const samples = trails[a.id]?.slice(0, TRAIL_POINTS);
      if (!samples?.length || samples.length <= a.trail.length) return a;
      changed = true;
      return {
        ...a,
        trail: samples.map((p) => [p.lat, p.lon] as [number, number]).reverse(),
        trailTs: samples[0].ts,
      };
    });
    return changed ? { assets, roster: s.roster } : s;
  });
}

// Server protocol (vtc_api.tracks): a snapshot (`replace`) holds every track in the bbox; a delta
// upserts tracks, flags stale ones and drops removed ones.
export function applyTracks(
  upserts: TrackAsset[],
  stale: string[],
  removed: string[],
  replace = false,
) {
  trackStore.setState((s) => {
    const prev = new Map(s.assets.map((a) => [a.id, a]));
    const next = new Map(replace ? [] : prev);
    for (const t of upserts) next.set(t.id, withTrail(t, prev.get(t.id)));
    for (const id of stale) {
      const t = next.get(id);
      if (t) next.set(id, { ...t, stale: true });
    }
    for (const id of removed) next.delete(id);
    const assets = [...next.values()];
    const sameSet = assets.length === prev.size && assets.every((a) => prev.has(a.id));
    return { assets, roster: sameSet ? s.roster : assets };
  });
}
