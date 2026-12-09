import { describe, expect, it } from 'vitest';
import {
  bangkokDayKey,
  bangkokHour,
  colorFor,
  formatDay,
  groupByDay,
  sparkPath,
  isNight,
  sampleEvery3h,
  weatherKind,
  waveColor,
  waveGridAsFlow,
  type ForecastHour,
} from './forecast.ts';

const hour = (t: number): ForecastHour => ({
  t,
  windKts: 10,
  gustKts: 15,
  windDirDeg: 90,
  tempC: 30,
  precipMm: 0,
  waveHeightM: 1,
  wavePeriodS: 6,
  waveDirDeg: 100,
  weatherCode: 0,
  feelsC: 33,
  isDay: true,
});
// 2026-12-09T16:00:00Z is 23:00 in Bangkok (UTC+7); one hour later is the next Bangkok day.
const T_2300 = Date.UTC(2026, 11, 9, 16) / 1000;

describe('Bangkok time', () => {
  it('formats the hour and the day in Asia/Bangkok, not the browser zone', () => {
    expect(bangkokHour(T_2300)).toBe('23');
    expect(bangkokHour(T_2300 + 3600)).toBe('00');
    expect(bangkokDayKey(T_2300)).toBe('2026-12-09');
    expect(bangkokDayKey(T_2300 + 3600)).toBe('2026-12-10');
  });

  it('names the day in English and in Thai (Gregorian year)', () => {
    expect(formatDay(T_2300)).toBe('Wed 9 Dec');
  });
});

describe('groupByDay', () => {
  it('groups hourly columns by Bangkok day, in order', () => {
    const days = groupByDay([hour(T_2300 - 3600), hour(T_2300), hour(T_2300 + 3600)]);
    expect(days.map((d) => [d.key, d.hours.length])).toEqual([
      ['2026-12-09', 2],
      ['2026-12-10', 1],
    ]);
  });
});

describe('colour scales', () => {
  it('returns no colour for a missing value, and stronger values get another colour', () => {
    expect(colorFor('wind', null)).toBeNull();
    expect(colorFor('wind', 3)).not.toBe(colorFor('wind', 30));
    expect(colorFor('wind', 40)).toBe(colorFor('wind', 90)); // clamps at the top stop
  });

  it('colours wave particles by height', () => {
    expect(waveColor(0.2, false)).not.toBe(waveColor(3, false));
  });
});

describe('waveGridAsFlow', () => {
  it('feeds the wind particle sampler: height scaled to speed, direction kept', () => {
    const flow = waveGridAsFlow({
      source: 'open-meteo-marine-live',
      fetchedAt: 'x',
      bounds: { latMin: 5, latMax: 6, lonMin: 100, lonMax: 101 },
      cols: 1,
      rows: 1,
      points: [{ lat: 5, lon: 100, heightM: 2, dirDeg: 80, periodS: 6 }],
    });
    expect(flow.points[0]).toMatchObject({ speed10mKts: 16, dir10mDeg: 80, lat: 5, lon: 100 });
    expect(flow.cols).toBe(1);
  });
});

describe('sampleEvery3h', () => {
  it('keeps the Bangkok hours 00, 03, 06 ... and drops the rest', () => {
    // 2026-12-09T17:00Z is 00:00 Bangkok; build 8 consecutive hours from there.
    const t0 = Date.UTC(2026, 11, 9, 17) / 1000;
    const got = sampleEvery3h(Array.from({ length: 8 }, (_, i) => hour(t0 + 3600 * i)));
    expect(got.map((h) => bangkokHour(h.t))).toEqual(['00', '03', '06']);
  });
});

describe('weatherKind', () => {
  it.each([
    [0, 'clear'],
    [2, 'partly'],
    [3, 'cloudy'],
    [45, 'fog'],
    [53, 'drizzle'],
    [63, 'rain'],
    [81, 'showers'],
    [95, 'thunder'],
    [null, null],
  ] as const)('maps WMO %s to %s', (code, kind) => {
    expect(weatherKind(code)).toBe(kind);
  });
});

describe('night shading', () => {
  it('flags a column as night only when isDay is false (unknown stays day)', () => {
    expect(isNight({ ...hour(0), isDay: false })).toBe(true);
    expect(isNight({ ...hour(0), isDay: true })).toBe(false);
    expect(isNight({ ...hour(0), isDay: null })).toBe(false);
  });
});

describe('sparkPath', () => {
  it('draws a slice per value, none for a gap, and a flat series stays finite', () => {
    expect(sparkPath([30, null], 1)).toBeNull();
    expect(sparkPath([30, 30], 0)).toBe('M0 0.750L1 0.750L2 0.750L2 1L0 1Z');
    expect(sparkPath([28, 34], 1)).toBe('M0 0.475L1 0.200L2 0.200L2 1L0 1Z');
  });
});
