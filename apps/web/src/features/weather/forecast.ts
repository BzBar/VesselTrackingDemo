import type { components } from '../../api/schema';
import type { WindGridPayload } from '../../types/tracking.ts';

export type ForecastHour = components['schemas']['ForecastHour'];
export type Forecast = components['schemas']['Forecast'];
export type WaveGrid = components['schemas']['WaveGrid'];

const ZONE = 'Asia/Bangkok';
const zoned = (locale: string, opts: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale, { timeZone: ZONE, ...opts });

// Server times are unix seconds (UTC); everything shown is Bangkok time.
export const bangkokHour = (t: number) =>
  zoned('en-GB', { hour: '2-digit', hourCycle: 'h23' }).format(t * 1000);
export const bangkokDayKey = (t: number) =>
  zoned('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(t * 1000);
export const formatDay = (t: number) =>
  zoned('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
    .format(t * 1000)
    .replace(/,/g, '');

// Windy-style columns: every 3 hours from Bangkok midnight.
export const sampleEvery3h = (hours: ForecastHour[]) =>
  hours.filter((h) => Number(bangkokHour(h.t)) % 3 === 0);

export const isNight = (h: ForecastHour) => h.isDay === false;

export type WeatherKind =
  'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'showers' | 'thunder';

// WMO weather code to an icon family. Snow does not occur in the area: it reads as cloud.
export function weatherKind(code: number | null): WeatherKind | null {
  if (code === null) return null;
  if (code === 0) return 'clear';
  if (code <= 2) return 'partly';
  if (code === 3) return 'cloudy';
  if (code === 45 || code === 48) return 'fog';
  if (code >= 51 && code <= 57) return 'drizzle';
  if (code >= 61 && code <= 67) return 'rain';
  if (code >= 80 && code <= 86) return 'showers';
  if (code >= 95) return 'thunder';
  return 'cloudy';
}

export const formatDayLong = (t: number) =>
  zoned('en-GB', { weekday: 'long', day: 'numeric' })
    .format(t * 1000)
    .replace(/,/g, '');

// Area under a line across the column strip: each cell draws its own slice, joined at the
// mid-points to its neighbours (viewBox 0 0 2 1, stretched to the cell). Null when no value.
export function sparkPath(values: Array<number | null>, i: number): string | null {
  const v = values[i];
  if (v === null || v === undefined) return null;
  const nums = values.filter((x): x is number => x !== null);
  const lo = Math.min(...nums);
  const span = Math.max(...nums) - lo || 1;
  const y = (x: number) => (0.75 - ((x - lo) / span) * 0.55).toFixed(3);
  const mid = (n: number | null | undefined) => (n === null || n === undefined ? v : (n + v) / 2);
  return `M0 ${y(mid(values[i - 1]))}L1 ${y(v)}L2 ${y(mid(values[i + 1]))}L2 1L0 1Z`;
}

export interface Day {
  key: string;
  start: number;
  hours: ForecastHour[];
}

export function groupByDay(hours: ForecastHour[]): Day[] {
  const days: Day[] = [];
  for (const h of hours) {
    const key = bangkokDayKey(h.t);
    const last = days.at(-1);
    if (last?.key === key) last.hours.push(h);
    else days.push({ key, start: h.t, hours: [h] });
  }
  return days;
}

// Subtle ramps: [value, r, g, b]. Used at low alpha so they read on light and dark.
type Stops = Array<[number, number, number, number]>;
const SCALES = {
  wind: [
    [0, 56, 189, 248],
    [10, 52, 211, 153],
    [20, 251, 191, 36],
    [30, 239, 68, 68],
  ],
  temp: [
    [22, 56, 189, 248],
    [28, 251, 191, 36],
    [34, 239, 68, 68],
  ],
  precip: [
    [0, 148, 163, 184],
    [1, 56, 189, 248],
    [5, 99, 102, 241],
    [15, 168, 85, 247],
  ],
  wave: [
    [0, 56, 189, 248],
    [1, 52, 211, 153],
    [2, 251, 191, 36],
    [3.5, 239, 68, 68],
  ],
  period: [
    [3, 56, 189, 248],
    [7, 52, 211, 153],
    [11, 251, 191, 36],
  ],
} satisfies Record<string, Stops>; // fmt: skip
export type Scale = keyof typeof SCALES;

function ramp(stops: Stops, v: number): [number, number, number] {
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (v <= first[0]) return [first[1], first[2], first[3]];
  if (v >= last[0]) return [last[1], last[2], last[3]];
  const i = stops.findIndex((s) => s[0] >= v);
  const [v0, ...a] = stops[i - 1];
  const [v1, ...b] = stops[i];
  const k = (v - v0) / (v1 - v0);
  return [0, 1, 2].map((n) => Math.round(a[n] + (b[n] - a[n]) * k)) as [number, number, number];
}

export function colorFor(scale: Scale, value: number | null, alpha = 0.4): string | null {
  if (value === null) return null;
  const [r, g, b] = ramp(SCALES[scale], value);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Particle colour by wave height (m): same hues as the wind particles.
export function waveColor(heightM: number, isDark: boolean): string {
  const [r, g, b] = ramp(SCALES.wave, heightM);
  return `rgba(${r}, ${g}, ${b}, ${isDark ? 0.85 : 0.9})`;
}

// Wave height drawn as flow speed: 1 m moves like 8 kt of wind.
export const WAVE_FLOW_PER_M = 8;

// The particle canvas samples a wind grid: waves reuse it (waves come FROM dirDeg, like wind).
export function waveGridAsFlow(g: WaveGrid): WindGridPayload {
  return {
    source: 'open-meteo-live',
    fetchedAt: g.fetchedAt,
    bounds: g.bounds,
    cols: g.cols,
    rows: g.rows,
    points: g.points.map((p) => ({
      lat: p.lat,
      lon: p.lon,
      speed10mKts: p.heightM * WAVE_FLOW_PER_M,
      dir10mDeg: p.dirDeg,
      gust10mKts: p.heightM * WAVE_FLOW_PER_M,
      speed80mKts: p.heightM * WAVE_FLOW_PER_M,
      dir80mDeg: p.dirDeg,
    })),
  };
}
