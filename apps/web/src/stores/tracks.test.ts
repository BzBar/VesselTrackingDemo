import { afterEach, describe, expect, it } from 'vitest';
import type { TrackAsset } from '../types/tracking.ts';
import {
  advanceTracks,
  cycleSimSpeed,
  getLiveAsset,
  resetTracks,
  toggleSimRunning,
  trackStore,
} from './tracks.ts';

// Due north at 60 kts: 12 s x simSpeed 2 = 0.4 NM per tick.
const asset = (over: Partial<TrackAsset> = {}): TrackAsset =>
  ({
    id: 'v1',
    lat: 10,
    lon: 100,
    headingDeg: 0,
    baseSpeedKts: 60,
    trail: [[10, 100]],
    waypoints: [
      [11, 100],
      [10, 100],
    ],
    waypointIndex: 0,
    ...over,
  }) as TrackAsset;

afterEach(resetTracks);

describe('track store', () => {
  it('moves each asset toward its waypoint and extends the trail', () => {
    trackStore.setState({ assets: [asset()], roster: [asset()] });
    advanceTracks();
    const [moved] = trackStore.getState().assets;
    expect(moved.lat).toBeCloseTo(10 + 0.4 / 60, 4);
    expect(moved.lon).toBeCloseTo(100, 6);
    expect(moved.trail).toHaveLength(2);
  });

  it('snaps to a reached waypoint and turns to the next one', () => {
    trackStore.setState({ assets: [asset({ lat: 10.999 })] });
    advanceTracks();
    const [moved] = trackStore.getState().assets;
    expect([moved.lat, moved.waypointIndex, Math.round(moved.headingDeg)]).toEqual([11, 1, 180]);
  });

  it('keeps only the last 26 trail points', () => {
    const trail = Array.from({ length: 26 }, (_, i): [number, number] => [i, i]);
    trackStore.setState({ assets: [asset({ trail })] });
    advanceTracks();
    expect(trackStore.getState().assets[0].trail).toHaveLength(26);
    expect(trackStore.getState().assets[0].trail[0]).toEqual([1, 1]);
  });

  it('does not touch the roster on a tick', () => {
    const roster = trackStore.getState().roster;
    advanceTracks();
    expect(trackStore.getState().roster).toBe(roster);
    expect(trackStore.getState().assets).not.toBe(roster);
  });

  it('reads the live position of an asset', () => {
    trackStore.setState({ assets: [asset({ lat: 12 })] });
    expect(getLiveAsset('v1')?.lat).toBe(12);
    expect(getLiveAsset('nope')).toBeUndefined();
  });

  it('toggles play/pause and cycles speed 1 -> 2 -> 5 -> 1', () => {
    expect(trackStore.getState()).toMatchObject({ simRunning: true, simSpeed: 2 });
    toggleSimRunning();
    const speeds = [1, 2, 3].map(() => (cycleSimSpeed(), trackStore.getState().simSpeed));
    expect([trackStore.getState().simRunning, ...speeds]).toEqual([false, 5, 1, 2]);
  });
});
