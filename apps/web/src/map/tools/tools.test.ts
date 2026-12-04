// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { INITIAL_FLEET } from '../../data/thailandFleetSeed.ts';
import { extentSummary } from './bookmarks.tsx';
import { circleRadiusNm, closePolygon } from './draw.tsx';
import { followTarget } from './follow.ts';
import { formatArea, formatBearing, formatDistance, measureMetrics } from './measure.tsx';

// 1 degree of arc on a 6371.0088 km sphere = 111.195 km = 60.04 NM.
const NORTH_1DEG: Array<[number, number]> = [
  [0, 0],
  [1, 0],
];

describe('measure', () => {
  it('sums a path and reports the bearing of the last leg', () => {
    const m = measureMetrics([...NORTH_1DEG, [1, 1]], 'distance');
    expect(m.nm).toBeCloseTo(120.07, 1);
    expect(formatBearing(m.bearing)).toBe('090°T');
    expect(formatBearing(measureMetrics(NORTH_1DEG, 'distance').bearing)).toBe('000°T');
    expect(formatBearing(null)).toBe('000°T');
  });

  it('formats distance in NM, km and m', () => {
    const { nm, km } = measureMetrics(NORTH_1DEG, 'distance');
    expect(formatDistance(nm, km, 'nm')).toBe('60.04 NM');
    expect(formatDistance(nm, km, 'km')).toBe('111.20 km');
    expect(formatDistance(nm, km, 'm')).toBe('111,195 m');
  });

  it('measures area and closes the perimeter only in area mode', () => {
    const square: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const area = measureMetrics(square, 'area');
    expect(area.areaSqKm).toBeCloseTo(12363, -1);
    expect(area.perimeterNm).toBeCloseTo(240.15, 1);
    const path = measureMetrics(square, 'distance');
    expect(path.areaSqKm).toBe(0);
    expect(path.perimeterNm).toBeCloseTo(180.11, 1);
    expect(measureMetrics(square.slice(0, 2), 'area').areaSqKm).toBe(0);
  });

  it('formats area in sq.km, sq.NM and sq.m', () => {
    expect(formatArea(1000, 'sqkm')).toBe('1000.00 sq.km');
    expect(formatArea(1000, 'sqnm')).toBe('291.55 sq.NM');
    expect(formatArea(1.5, 'sqm')).toBe('1,500,000 sq.m');
  });
});

describe('draw', () => {
  it('rounds the circle radius to 0.1 NM with a 0.5 NM minimum', () => {
    expect(circleRadiusNm([0, 0], [1, 0])).toBe(60);
    expect(circleRadiusNm([0, 0], [0, 0])).toBe(0.5);
  });

  it('closes a polygon of 3+ vertices and refuses fewer', () => {
    const pts: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [1, 1],
    ];
    expect(closePolygon(pts)).toEqual({ kind: 'polygon', rings: [[...pts, [0, 0]]] });
    expect(closePolygon(pts.slice(0, 2))).toBeNull();
  });
});

describe('follow', () => {
  it('returns the followed asset position, or null when it is gone', () => {
    const asset = INITIAL_FLEET[1];
    expect(followTarget(INITIAL_FLEET, asset.id)).toEqual([asset.lat, asset.lon]);
    expect(followTarget(INITIAL_FLEET, 'missing')).toBeNull();
  });
});

describe('bookmarks', () => {
  it('summarises an extent as centre and zoom', () => {
    expect(extentSummary({ id: 'x', label: 'X', center: [9.1549, 101.25], zoom: 7 })).toBe(
      '9.15°, 101.25° · Z7',
    );
  });
});
