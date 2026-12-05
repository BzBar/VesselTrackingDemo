import { afterEach, describe, expect, it } from 'vitest';
import type { TrackAsset } from '../types/tracking.ts';
import { applyTracks, getLiveAsset, resetTracks, trackStore } from './tracks.ts';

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

  it('builds a trail of the last 26 positions, kept across snapshots', () => {
    for (let i = 0; i < 30; i++) applyTracks([track('a', i)], [], []);
    applyTracks([track('a', 29)], [], [], true); // same position: no new point
    const { trail } = getLiveAsset('a')!;
    expect(trail).toHaveLength(26);
    expect([trail[0], trail[25]]).toEqual([
      [4, 100],
      [29, 100],
    ]);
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
