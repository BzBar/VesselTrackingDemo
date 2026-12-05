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
}

const TRAIL_POINTS = 26;
const initial = (): TrackState => ({ assets: [], roster: [] });

// Vanilla store: the socket writes here outside React; components read it through narrow selectors.
export const trackStore = createStore<TrackState>()(initial);
export const useTracks = <T>(selector: (s: TrackState) => T): T => useStore(trackStore, selector);
export const resetTracks = () => trackStore.setState(initial(), true);

export const getLiveAsset = (id: string) => trackStore.getState().assets.find((a) => a.id === id);

// The trail is this browser's: positions seen since it subscribed, a point per change.
function withTrail(next: TrackAsset, prev: TrackAsset | undefined): TrackAsset {
  const trail = prev?.trail ?? [];
  const last = trail.at(-1);
  const moved = !last || last[0] !== next.lat || last[1] !== next.lon;
  return {
    ...next,
    trail: moved
      ? [...trail, [next.lat, next.lon] as [number, number]].slice(-TRAIL_POINTS)
      : trail,
  };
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
