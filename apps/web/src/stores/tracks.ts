import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { INITIAL_FLEET } from '../data/thailandFleetSeed.ts';
import type { TrackAsset } from '../types/tracking.ts';
import {
  computeBearingDeg,
  haversineDistanceNm,
  movePointAlongBearing,
} from '../utils/spatialMath.ts';

interface TrackState {
  // Live positions: replaced on every tick. Only the map and the inspector subscribe to this.
  assets: TrackAsset[];
  // Same assets with the positions they had when the set last changed. A tick never replaces it,
  // so lists (drawer roster, rule targets) do not re-render per tick.
  roster: TrackAsset[];
  simRunning: boolean;
  simSpeed: number;
}

const initial = (): TrackState => ({
  assets: INITIAL_FLEET,
  roster: INITIAL_FLEET,
  simRunning: true,
  simSpeed: 2,
});

// Vanilla store: ticks write here outside React; components read it through narrow selectors.
export const trackStore = createStore<TrackState>()(initial);
export const useTracks = <T>(selector: (s: TrackState) => T): T => useStore(trackStore, selector);
export const resetTracks = () => trackStore.setState(initial(), true);

export const getLiveAsset = (id: string) => trackStore.getState().assets.find((a) => a.id === id);
export const toggleSimRunning = () => trackStore.setState((s) => ({ simRunning: !s.simRunning }));
export const cycleSimSpeed = () =>
  trackStore.setState((s) => ({ simSpeed: s.simSpeed === 1 ? 2 : s.simSpeed === 2 ? 5 : 1 }));

function advanceAsset(asset: TrackAsset, simSpeed: number): TrackAsset {
  const targetWp = asset.waypoints[asset.waypointIndex];
  if (!targetWp) return asset;

  const distToWpNm = haversineDistanceNm(asset.lat, asset.lon, targetWp[0], targetWp[1]);

  // Advance distance scaled for crisp visible motion on Gulf scale
  const stepSeconds = 12 * simSpeed;
  const stepNm = (asset.baseSpeedKts * stepSeconds) / 3600;

  let nextLat: number;
  let nextLon: number;
  let nextWpIndex = asset.waypointIndex;
  let heading: number;

  if (distToWpNm <= stepNm) {
    nextLat = targetWp[0];
    nextLon = targetWp[1];
    nextWpIndex = (asset.waypointIndex + 1) % asset.waypoints.length;
    const upcoming = asset.waypoints[nextWpIndex];
    heading = computeBearingDeg(nextLat, nextLon, upcoming[0], upcoming[1]);
  } else {
    heading = computeBearingDeg(asset.lat, asset.lon, targetWp[0], targetWp[1]);
    [nextLat, nextLon] = movePointAlongBearing(asset.lat, asset.lon, heading, stepNm);
  }

  const nextTrail = [...asset.trail, [nextLat, nextLon] as [number, number]].slice(-26);

  return {
    ...asset,
    lat: nextLat,
    lon: nextLon,
    headingDeg: heading,
    waypointIndex: nextWpIndex,
    trail: nextTrail,
  };
}

// One simulation tick (SPEC §2.4.1): step = baseSpeedKts x 12 s x simSpeed, trail of 26 points.
export const advanceTracks = () =>
  trackStore.setState((s) => ({ assets: s.assets.map((a) => advanceAsset(a, s.simSpeed)) }));
