// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { clampRect, loadRect, moveRect, resizeRect, saveRect } from './panelRect.ts';

const VIEW = { w: 1000, h: 600 };
const R = { x: 100, y: 100, w: 500, h: 300 };

afterEach(() => window.localStorage.clear());

describe('forecast panel geometry', () => {
  it('a drag never leaves the map viewport', () => {
    expect(moveRect(R, -500, -500, VIEW)).toEqual({ ...R, x: 0, y: 0 });
    expect(moveRect(R, 9999, 9999, VIEW)).toEqual({ ...R, x: 500, y: 300 });
    expect(moveRect(R, 20, -10, VIEW)).toEqual({ ...R, x: 120, y: 90 });
  });

  it('resize respects min and max size and the viewport', () => {
    expect(resizeRect(R, 'se', -999, -999, VIEW)).toMatchObject({ w: 360, h: 160 });
    expect(resizeRect(R, 'se', 9999, 9999, VIEW)).toEqual({ x: 100, y: 100, w: 900, h: 500 });
  });

  it('west and north edges keep the far edge fixed', () => {
    expect(resizeRect(R, 'w', 50, 0, VIEW)).toEqual({ x: 150, y: 100, w: 450, h: 300 });
    // shrinking past the minimum stops at the minimum, right edge still at 600
    expect(resizeRect(R, 'nw', 999, 999, VIEW)).toEqual({ x: 240, y: 240, w: 360, h: 160 });
    expect(resizeRect(R, 'n', 0, -999, VIEW)).toEqual({ x: 100, y: 0, w: 500, h: 400 });
  });

  it('a viewport smaller than the minimum keeps the minimum at the origin', () => {
    expect(clampRect(R, { w: 200, h: 100 })).toEqual({ x: 0, y: 0, w: 360, h: 160 });
  });

  it('saves and restores, and ignores bad storage', () => {
    expect(loadRect()).toBeNull();
    saveRect(R);
    expect(loadRect()).toEqual(R);
    saveRect(null);
    expect(loadRect()).toBeNull();
    window.localStorage.setItem('vtc_forecast_rect', JSON.stringify({ x: 'a', y: 1, w: 2, h: 3 }));
    expect(loadRect()).toBeNull();
    window.localStorage.setItem('vtc_forecast_rect', '{oops');
    expect(loadRect()).toBeNull();
  });
});
