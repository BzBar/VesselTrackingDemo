import { afterEach, describe, expect, it } from 'vitest';
import type { TrackAsset } from '../types/tracking.ts';
import { applyTracks, getLiveAsset, resetTracks, seedTrails, trackStore } from './tracks.ts';

const track = (id: string, lat = 10, lon = 100, over: Partial<TrackAsset> = {}): TrackAsset =>
  ({ id, lat, lon, trail: [], ...over }) as TrackAsset;
const ids = () => trackStore.getState().assets.map((a) => a.id);

afterEach(resetTracks);

describe('track store', () => {
  it('a snapshot replaces every track', () => {
    applyTracks([track('a'), track('b')], [], [], true);
    applyTracks([track('b'), track('c')], [], [], true);
    expect(ids()).toEqual(['b', 'c']);
  });

  it('a delta upserts, marks stale and removes', () => {
    applyTracks([track('a'), track('b'), track('c')], [], [], true);
    applyTracks([track('a', 11), track('d')], ['b', 'unknown'], ['c']);
    const { assets } = trackStore.getState();
    expect(assets.map((a) => [a.id, a.lat, a.stale ?? false])).toEqual([
      ['a', 11, false],
      ['b', 10, true],
      ['d', 10, false],
    ]);
  });

  it('keeps one trail point per 10 s of report time, 15 at most, across snapshots', () => {
    const at = (i: number, sec: number) => track('a', i, 100, { ts: sec * 1000 });
    // a fast vessel reporting every 3 s for 10 minutes: 201 reports, a dot per 10 s
    for (let i = 0; i <= 200; i++) applyTracks([at(i, i * 3)], [], []);
    applyTracks([at(200, 600)], [], [], true); // same report time: no new point
    const { trail } = getLiveAsset('a')!;
    expect(trail).toHaveLength(15);
    expect(trail.at(-1)![0]).toBeGreaterThan(195);
    const gaps = trail.slice(1).map((p, i) => p[0] - trail[i][0]);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(3); // at least 10 s = 3.3 reports apart
    // a slow vessel (one report in 25 s) gets a dot per report, past the 10 s step
    applyTracks([track('s', 1, 1, { ts: 0 }), track('s', 2, 2, { ts: 5_000 })], [], []);
    applyTracks([track('s', 3, 3, { ts: 25_000 })], [], []);
    expect(getLiveAsset('s')!.trail.map((p) => p[0])).toEqual([2, 3]);
  });

  it('seeds trails from the server, oldest first, only when they have more points', () => {
    applyTracks([track('a', 10, 100, { ts: 600_000 }), track('b')], [], [], true);
    const sample = (m: number) => ({ ts: 600_000 - m * 10_000, lat: 10 - m, lon: 100 });
    seedTrails({ a: [0, 1, 2, 3].map(sample), b: [] });
    const a = getLiveAsset('a')!;
    expect(a.trail.map((p) => p[0])).toEqual([7, 8, 9, 10]);
    expect(a.trailTs).toBe(600_000);
    seedTrails({ a: [sample(0)] }); // shorter than what it has: ignored
    expect(getLiveAsset('a')!.trail).toHaveLength(4);
    applyTracks([track('a', 10.5, 100, { ts: 605_000 })], [], []); // 5 s later: no new dot
    expect(getLiveAsset('a')!.trail).toHaveLength(4);
    applyTracks([track('a', 11, 100, { ts: 610_000 })], [], []);
    expect(getLiveAsset('a')!.trail.at(-1)).toEqual([11, 100]);
    seedTrails({ a: Array.from({ length: 40 }, (_, i) => sample(i)) }); // capped at 15
    expect(getLiveAsset('a')!.trail).toHaveLength(15);
  });

  it('keeps the roster while only positions change', () => {
    applyTracks([track('a')], [], [], true);
    const roster = trackStore.getState().roster;
    applyTracks([track('a', 12)], ['a'], []);
    expect(trackStore.getState().roster).toBe(roster);
    applyTracks([track('b')], [], []);
    expect(trackStore.getState().roster.map((a) => a.id)).toEqual(['a', 'b']);
  });

  it('reads the live position of an asset', () => {
    applyTracks([track('v1', 12)], [], [], true);
    expect(getLiveAsset('v1')?.lat).toBe(12);
    expect(getLiveAsset('nope')).toBeUndefined();
  });
});
