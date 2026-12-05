// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_FLEET } from '../../data/thailandFleetSeed.ts';
import { frameBatcher } from './canvasLayer.ts';
import { buildHitGrid, hitTest, trackStyle } from './trackCanvas.ts';

describe('hit-testing on screen coordinates', () => {
  const grid = buildHitGrid([
    { id: 'a', x: 100, y: 100 },
    { id: 'b', x: 120, y: 100 },
    { id: 'far', x: 400, y: 300 },
  ]);

  it('the nearest icon centre wins when icons overlap', () => {
    expect(hitTest(grid, 104, 100)).toBe('a');
    expect(hitTest(grid, 116, 100)).toBe('b');
  });

  it('hits the hull tip at any heading (12 px from the centre) and misses beyond the icon', () => {
    // Bow of a 36 px icon sits 12 px from the centre; rotation moves it around that circle.
    expect(hitTest(grid, 400, 300 - 12)).toBe('far'); // heading 0
    expect(hitTest(grid, 400 + 12, 300)).toBe('far'); // heading 90
    expect(hitTest(grid, 400 - 8.5, 300 + 8.5)).toBe('far'); // heading 225
    expect(hitTest(grid, 400 + 20, 300)).toBeNull();
  });

  it('finds icons across grid cell borders', () => {
    const edge = buildHitGrid([{ id: 'e', x: 31, y: 31 }]);
    expect(hitTest(edge, 33, 33)).toBe('e');
    expect(hitTest(edge, 24, 40)).toBe('e');
  });
});

describe('track style', () => {
  const vessel = INITIAL_FLEET.find((a) => a.domain === 'vessel' && a.assetType === 'PSV')!;

  it('dims stale tracks to 0.4 and draws live ones opaque', () => {
    expect(trackStyle(vessel, false, false, true).alpha).toBe(1);
    expect(trackStyle({ ...vessel, stale: true }, false, false, true).alpha).toBe(0.4);
  });

  it('rings the selected track, and an alert ring wins over selection', () => {
    expect(trackStyle(vessel, false, false, true).ring).toBeNull();
    expect(trackStyle(vessel, true, false, true).ring).toBe('#22D3EE');
    expect(trackStyle(vessel, true, false, false).ring).toBe('#0284C7');
    const alerting = trackStyle(vessel, true, true, true);
    expect(alerting.ring).toBe('#EF4444');
    expect(alerting.fill).toBe('#EF4444');
  });

  it('colours tankers amber and patrols purple', () => {
    expect(trackStyle({ ...vessel, assetType: 'Tanker' }, false, false, true).fill).toBe('#F59E0B');
    expect(trackStyle({ ...vessel, assetType: 'Patrol' }, false, false, true).fill).toBe('#A855F7');
  });
});

describe('frame batching', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('runs many requests in one frame as one draw, and none after cancel', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => frames.splice(0));
    const draw = vi.fn();
    const batch = frameBatcher(draw);
    batch.request();
    batch.request();
    batch.request();
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(draw).toHaveBeenCalledTimes(1);
    batch.request();
    batch.cancel();
    expect(frames).toHaveLength(0);
    expect(draw).toHaveBeenCalledTimes(1);
  });
});
