// Writes packages/fixtures/weather.json: what legacy/server.ts returns from /api/weather/* for
// canned upstream bodies (T-107 contract tests). Run: make fixtures
// fetchedAt is dropped (wall clock). Hourly arrays are constant so the UTC hour does not matter.
import { writeFileSync } from 'node:fs';

type Upstream = { status: number; body: unknown };
type Feed = 'wind' | 'marine' | 'radar';

const ok = (body: unknown): Upstream => ({ status: 200, body });
const DOWN: Upstream = { status: 503, body: { error: 'unavailable' } };
const hourly = (v: number | null): Array<number | null> => Array.from({ length: 24 }, () => v);

// 7x7 = 49 points. Values hit JS rounding ties (x.x5 exact in binary), nulls and missing fields.
const windItems = Array.from({ length: 49 }, (_, i) => ({
  latitude: 0,
  longitude: 0,
  ...(i % 11 === 5
    ? {}
    : {
        current: {
          wind_speed_10m: i % 7 === 3 ? null : 3 + i * 0.25,
          wind_direction_10m: (i * 37.5) % 360,
          ...(i % 5 === 0 ? {} : { wind_gusts_10m: 4.125 + i * 0.5 }),
        },
      }),
  ...(i % 4 === 1
    ? {}
    : {
        hourly: {
          wind_speed_80m: hourly(i % 6 === 2 ? null : 6.05 + i),
          wind_direction_80m: hourly((i * 41.5) % 360),
        },
      }),
}));

const marineItems = Array.from({ length: 8 }, (_, i) =>
  i === 6
    ? {}
    : {
        current: {
          wave_height: i === 2 ? null : 0.625 + i * 0.25,
          wave_direction: 60 + i * 12.5,
          wave_period: 5.25 + i * 0.5,
          ...(i === 3 ? {} : { wind_wave_height: 0.375 + i * 0.1 }),
          swell_wave_height: i === 4 ? null : 0.3 + i * 0.05,
          sea_surface_temperature: i === 5 ? null : 28.25 + i * 0.1,
        },
      },
);

const frames = [
  { time: 1764806400, path: '/v2/radar/1764806400' },
  { time: 1764807000, path: '/v2/radar/a1b2c3d4e5f6' },
];

const CASES: Array<{ name: string; feed: Feed; upstream: Upstream }> = [
  { name: 'wind live', feed: 'wind', upstream: ok(windItems) },
  { name: 'wind upstream 503', feed: 'wind', upstream: DOWN },
  { name: 'wind wrong length', feed: 'wind', upstream: ok(windItems.slice(1)) },
  { name: 'marine live', feed: 'marine', upstream: ok(marineItems) },
  { name: 'marine upstream 503', feed: 'marine', upstream: DOWN },
  {
    name: 'radar live',
    feed: 'radar',
    upstream: ok({ host: 'https://tilecache.rainviewer.com', radar: { past: frames } }),
  },
  { name: 'radar default host', feed: 'radar', upstream: ok({ radar: { past: frames } }) },
  { name: 'radar no frames', feed: 'radar', upstream: ok({ radar: { past: [] } }) },
  { name: 'radar upstream 503', feed: 'radar', upstream: DOWN },
];

const PORT = 39117;
const realFetch = globalThis.fetch;
let current: Upstream = DOWN;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith(`http://127.0.0.1:${PORT}/`)) return realFetch(input, init);
  return Response.json(current.body, { status: current.status });
};
process.env.PORT = String(PORT);
await import('../legacy/server.ts');

const PATHS: Record<Feed, string> = {
  wind: 'thailand-wind',
  marine: 'thailand-marine',
  radar: 'thailand-radar',
};
const get = async (feed: Feed): Promise<Record<string, unknown>> => {
  for (let tries = 0; ; tries++) {
    try {
      const res = await realFetch(`http://127.0.0.1:${PORT}/api/weather/${PATHS[feed]}?refresh=1`);
      return (await res.json()) as Record<string, unknown>;
    } catch (err) {
      if (tries > 50) throw err;
      await new Promise((r) => setTimeout(r, 100)); // server still starting
    }
  }
};

const out = [];
for (const c of CASES) {
  current = c.upstream;
  const { fetchedAt, ...expected } = await get(c.feed);
  if (typeof fetchedAt !== 'string') throw new Error(`${c.name}: no fetchedAt`);
  out.push({ ...c, expected });
}
writeFileSync(
  new URL('../packages/fixtures/weather.json', import.meta.url),
  JSON.stringify(out, null, 2) + '\n',
);
console.log(`weather.json: ${out.length} cases`);
process.exit(0);
