// @vitest-environment jsdom
import type L from 'leaflet';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INITIAL_FLEET } from '../../data/thailandFleetSeed.ts';
import { buildLookup, type VesselSymbol } from '../../features/vesselTypes/api.ts';
import { frameBatcher } from './canvasLayer.ts';
import { NO_FILTER, type TrackFilter } from '../../features/tracks/activity.ts';
import type { TrackAsset } from '../../types/tracking.ts';
import { SYMBOL_PATHS } from '../../features/vesselTypes/symbols.ts';
import { createRotorLoop } from './rotorLoop.ts';
import {
  buildHitGrid,
  declutter,
  drawRotors,
  drawTracks,
  hitTest,
  labelText,
  showDetail,
  trackStyle,
} from './trackCanvas.ts';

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

  it('a ghost is outline only; the fill stays set for the sprite key', () => {
    expect(trackStyle(vessel, false, false, true).ghost).toBe(false);
    expect(trackStyle(vessel, false, false, true, undefined, true).ghost).toBe(true);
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

describe('vessel type style', () => {
  const vessel = INITIAL_FLEET.find((a) => a.domain === 'vessel')!;
  const rule = (name: string, ranges: number[][], colour: string, symbol: VesselSymbol) => ({
    id: name,
    name,
    ranges,
    colour,
    symbol,
  });
  const types = buildLookup([
    rule('Cargo', [[70, 79]], '#16A34A', 'barge'),
    rule('Platforms', [[90, 91]], '#111111', 'rig'),
    rule('Unknown', [[0, 19]], '#94A3B8', 'ship'),
  ]);

  it('styles by code range; a code in no range takes Unknown; alerting stays red', () => {
    const at = (vesselType: number, alerting = false) =>
      trackStyle({ ...vessel, vesselType }, false, alerting, true, types);
    expect([at(70).fill, at(70).symbol, at(79).symbol]).toEqual(['#16A34A', 'barge', 'barge']);
    expect([at(80).fill, at(80).symbol]).toEqual(['#94A3B8', 'ship']); // no rule: Unknown
    expect(at(91).symbol).toBe('rig');
    expect(at(70, true).fill).toBe('#EF4444');
    expect(trackStyle({ ...vessel, vesselType: 0 }, false, false, true, types).fill).not.toBe(
      '#94A3B8',
    ); // 0 = no code reported: the default style
  });

  it('turns ships to heading; rigs and FSOs stay upright', () => {
    const calls: number[][] = [];
    const ctx = {
      setTransform: (...m: number[]) => calls.push(m),
      drawImage: () => undefined,
      globalAlpha: 1,
    } as unknown as CanvasRenderingContext2D;
    const map = {
      latLngToContainerPoint: () => ({ x: 10, y: 10 }),
      getZoom: () => 5,
    } as unknown as L.Map;
    const draw = (vesselType: number) =>
      drawTracks(ctx, map, { x: 100, y: 100 } as L.Point, 1, {
        assets: [{ ...vessel, vesselType, headingDeg: 90 }],
        selected: null,
        alerting: new Set(),
        isDark: true,
        types,
      });
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    draw(70);
    draw(91);
    spy.mockRestore();
    expect(calls[0][1]).toBeCloseTo(1); // sin 90 deg
    expect(calls[1][1]).toBeCloseTo(0);
  });
});

describe('fleet and active filter on the canvas', () => {
  const [a, b] = INITIAL_FLEET.filter((x) => x.domain === 'vessel');
  const NOW = 1_700_000_000_000;
  const run = (assets: TrackAsset[], filter: TrackFilter) => {
    const drawn: string[] = [];
    const ctx = {
      setTransform: () => undefined,
      drawImage: () => drawn.push('x'),
    } as unknown as CanvasRenderingContext2D;
    const map = {
      latLngToContainerPoint: () => ({ x: 10, y: 10 }),
      getZoom: () => 5,
    } as unknown as L.Map;
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    const grid = drawTracks(ctx, map, { x: 100, y: 100 } as L.Point, 1, {
      assets, selected: null, alerting: new Set(), isDark: true, filter,
    }); // prettier-ignore
    spy.mockRestore();
    vi.restoreAllMocks();
    return { drawn: drawn.length, hits: [...grid.values()].flat().map((p) => p.id) };
  };
  const fresh = (x: TrackAsset, ageMin: number, oldData = false): TrackAsset => ({
    ...x,
    ts: NOW - ageMin * 60_000,
    oldData,
  });

  it('draws only the chosen fleet and hit-tests only what it draws', () => {
    const both = [fresh(a, 1), fresh(b, 1)];
    expect(run(both, NO_FILTER).drawn).toBe(2);
    const only = run(both, { mmsis: new Set([a.identifier]), activeOnly: true });
    expect(only.drawn).toBe(1);
    expect(only.hits).toEqual([a.id]);
  });

  it('Active on hides vessels older than 30 min and draws 15-30 min as ghosts (still hit)', () => {
    const old = run([fresh(a, 20), fresh(b, 40)], { mmsis: null, activeOnly: true });
    expect(old.hits).toEqual([a.id]);
    expect(run([fresh(a, 20, true)], NO_FILTER).hits).toEqual([a.id]);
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

describe('ship symbols', () => {
  it('rig and FSO keep their shapes; ship, tanker and barge are slim', () => {
    expect(SYMBOL_PATHS.rig).toBe('M13 7 L23 7 L29 13 L29 23 L23 29 L13 29 L7 23 L7 13 Z');
    expect(SYMBOL_PATHS.fso).toBe('M18 3 C27 6 27 30 18 33 C9 30 9 6 18 3 Z');
    const width = (path: string) => {
      const xs = [...path.matchAll(/(?:[MLC]| )(\d+(?:\.\d+)?) \d/g)].map((m) => Number(m[1]));
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(width(SYMBOL_PATHS.ship)).toBe(7);
    expect(width(SYMBOL_PATHS.tanker)).toBeLessThanOrEqual(9);
    expect(width(SYMBOL_PATHS.barge)).toBeLessThanOrEqual(8);
  });
});

describe('labels', () => {
  const vessel = INITIAL_FLEET.find((a) => a.domain === 'vessel')!;

  it('reads "name / 12.2 kts" with one decimal and a dash for a missing speed', () => {
    expect(labelText({ name: 'SC Brave', speedKts: 12.24 })).toBe('SC Brave / 12.2 kts');
    expect(labelText({ name: 'SC Brave', speedKts: 0 })).toBe('SC Brave / 0.0 kts');
    expect(labelText({ name: 'SC Brave', speedKts: Number.NaN })).toBe('SC Brave / –');
  });

  it('shows for every vessel from zoom 8, and below only for the selected one', () => {
    expect(showDetail(8, false)).toBe(true);
    expect(showDetail(7, false)).toBe(false);
    expect(showDetail(5, true)).toBe(true);
  });

  it('skips a label whose box overlaps one already placed', () => {
    const place = declutter();
    expect(place({ x: 10, y: 10, w: 80, h: 14 })).toBe(true);
    expect(place({ x: 50, y: 15, w: 80, h: 14 })).toBe(false);
    expect(place({ x: 50, y: 40, w: 80, h: 14 })).toBe(true);
    expect(place({ x: 300, y: 10, w: 80, h: 14 })).toBe(true);
  });

  const NOW = 1_700_000_000_000;
  const run = (zoom: number, selected: string | null, assets: TrackAsset[], filter = NO_FILTER) => {
    const texts: string[] = [];
    const ctx = {
      setTransform: () => undefined,
      drawImage: () => undefined,
      measureText: () => ({ width: 60 }),
      strokeText: () => undefined,
      fillText: (t: string) => texts.push(t),
    } as unknown as CanvasRenderingContext2D;
    const map = { latLngToContainerPoint: () => ({ x: 10, y: 10 }), getZoom: () => zoom };
    const spy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    drawTracks(ctx, map as unknown as L.Map, { x: 100, y: 100 } as L.Point, 1, {
      assets, selected, alerting: new Set(), isDark: true, filter,
    }); // prettier-ignore
    spy.mockRestore();
    vi.restoreAllMocks();
    return texts;
  };
  const named = (id: string, name: string, over: Partial<TrackAsset> = {}) =>
    ({ ...vessel, id, name, speedKts: 3, ts: NOW, ...over }) as TrackAsset;

  it('draws labels by the zoom rule, the selected one first when they collide, and respects filters', () => {
    const a = named('a', 'Alpha');
    const b = named('b', 'Bravo');
    expect(run(7, null, [a, b])).toEqual([]);
    expect(run(7, 'b', [a, b])).toEqual(['Bravo / 3.0 kts']);
    expect(run(8, 'b', [a, b])).toEqual(['Bravo / 3.0 kts']); // same spot: the selected wins
    expect(run(8, null, [a])).toEqual(['Alpha / 3.0 kts']);
    const only = { mmsis: new Set(['nobody']), activeOnly: false };
    expect(run(8, 'a', [a], only)).toEqual([]);
    expect(run(8, null, [named('o', 'Old', { ts: NOW - 40 * 60_000 })])).toEqual([]);
  });
});

describe('helicopter rotors', () => {
  const heli = INITIAL_FLEET.find((a) => a.domain === 'helicopter')!;
  const vessel = INITIAL_FLEET.find((a) => a.domain === 'vessel')!;

  it('are drawn for helicopters only, at the given angle', () => {
    const rotates: number[] = [];
    const ctx = new Proxy(
      { rotate: (a: number) => rotates.push(a) },
      { get: (t, k: string) => (t as Record<string, unknown>)[k] ?? (() => undefined) },
    ) as unknown as CanvasRenderingContext2D;
    const map = { latLngToContainerPoint: () => ({ x: 10, y: 10 }) } as unknown as L.Map;
    const view = {
      assets: [vessel, heli],
      selected: null,
      alerting: new Set<string>(),
      isDark: true,
    };
    expect(drawRotors(ctx, map, { x: 100, y: 100 } as L.Point, 1, view, 1.25)).toBe(1);
    expect(rotates).toEqual([1.25]);
  });

  describe('loop', () => {
    let reduced: boolean;
    beforeEach(() => {
      reduced = false;
      vi.useFakeTimers();
      vi.stubGlobal('matchMedia', () => ({
        get matches() {
          return reduced;
        },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }));
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    const hidden = (h: boolean) => {
      Object.defineProperty(document, 'hidden', { value: h, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('ticks about 20 times a second only while active and visible', () => {
      const draw = vi.fn();
      const loop = createRotorLoop(draw);
      vi.advanceTimersByTime(500);
      expect(draw).not.toHaveBeenCalled(); // no helicopters on screen
      loop.setActive(true);
      vi.advanceTimersByTime(1000);
      expect(draw).toHaveBeenCalledTimes(20);
      hidden(true);
      vi.advanceTimersByTime(1000);
      expect(draw).toHaveBeenCalledTimes(20);
      hidden(false);
      vi.advanceTimersByTime(100);
      expect(draw).toHaveBeenCalledTimes(22);
      loop.setActive(false);
      vi.advanceTimersByTime(1000);
      expect(draw).toHaveBeenCalledTimes(22);
      loop.dispose();
    });

    it('stays static with prefers-reduced-motion', () => {
      reduced = true;
      const draw = vi.fn();
      const loop = createRotorLoop(draw);
      const rest = loop.angle();
      loop.setActive(true);
      vi.advanceTimersByTime(1000);
      expect(draw).not.toHaveBeenCalled();
      expect(loop.angle()).toBe(rest);
      loop.dispose();
    });
  });
});
