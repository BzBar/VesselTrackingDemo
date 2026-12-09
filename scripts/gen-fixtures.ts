// Writes packages/fixtures/*.json from the TS originals (SPEC §7). Run: make fixtures
// normalizers.json is hand-written (the TS normalizers live inline in legacy/server.ts) and is not touched.
// geofence_scenarios.json and simulation.json are frozen: their TS originals (geofenceEngine.ts, the
// web simulation tick) left the web in T-306; the last generator is in git history (T-202, T-003).
import { writeFileSync } from 'node:fs';
import {
  computeBearingDeg,
  computePolygonAreaSqKm,
  formatCoordinate,
  formatCoordPair,
  getGeometryCenter,
  haversineDistanceKm,
  haversineDistanceNm,
  isPointInsideGeometry,
  movePointAlongBearing,
  sampleWindAt,
} from '../apps/web/src/utils/spatialMath.ts';
import type { GeofenceGeometry, WindGridPayload } from '../apps/web/src/types/tracking.ts';
import {
  INITIAL_FLEET,
  INITIAL_GEOFENCES,
  SECTOR_PRESETS,
  THAILAND_FACILITIES,
} from '../apps/web/src/data/thailandFleetSeed.ts';

const OUT = new URL('../packages/fixtures/', import.meta.url);
const write = (name: string, data: unknown): void => {
  writeFileSync(new URL(name, OUT), JSON.stringify(data, null, 2) + '\n');
  console.log(`${name}: ${Array.isArray(data) ? data.length : '?'} cases`);
};

type Pair = [number, number, number, number];
const PAIRS: Pair[] = [
  [13.69, 100.7501, 7.1847, 100.6087], // Suvarnabhumi -> Songkhla
  [12.6797, 101.0049, 9.45, 101.3],
  [0, 0, 0, 0], // same point
  [10.5, 101.5, 10.5, 101.5],
  [0, 0, 0, 180], // antipodal on equator
  [0, 179.5, 0, -179.5], // across antimeridian
  [89.9, 0, 89.9, 180], // near pole
  [-33.8688, 151.2093, 51.5074, -0.1278],
  [0, 0, 1, 0], // due north
  [0, 0, 0, 1], // due east
  [0, 0, -1, 0], // due south
  [0, 0, 0, -1], // due west
  [45, -100, 44.999, -100.001], // tiny
];

write(
  'distances.json',
  PAIRS.map(([lat1, lon1, lat2, lon2]) => ({
    lat1,
    lon1,
    lat2,
    lon2,
    km: haversineDistanceKm(lat1, lon1, lat2, lon2),
    nm: haversineDistanceNm(lat1, lon1, lat2, lon2),
  })),
);

write(
  'bearings.json',
  PAIRS.map(([lat1, lon1, lat2, lon2]) => ({
    lat1,
    lon1,
    lat2,
    lon2,
    deg: computeBearingDeg(lat1, lon1, lat2, lon2),
  })),
);

const MOVES: Array<[number, number, number, number]> = [
  [10.5, 101.5, 0, 10],
  [10.5, 101.5, 90, 10],
  [10.5, 101.5, 225, 37.5],
  [13.69, 100.75, 180, 0], // zero distance
  [0, 179.9, 90, 30], // crosses antimeridian, lon not wrapped
  [89.5, 0, 0, 60], // over the pole
  [-45, -60, 315, 1000],
  [7.18, 100.61, 361, 5], // bearing > 360
  [7.18, 100.61, -45, 5], // negative bearing
];

write(
  'moves.json',
  MOVES.map(([lat, lon, bearingDeg, distanceNm]) => ({
    lat,
    lon,
    bearingDeg,
    distanceNm,
    result: movePointAlongBearing(lat, lon, bearingDeg, distanceNm),
  })),
);

const SQUARE: GeofenceGeometry = {
  kind: 'polygon',
  rings: [
    [
      [10, 101],
      [10, 102],
      [11, 102],
      [11, 101],
    ],
  ],
};
const WITH_HOLE: GeofenceGeometry = {
  kind: 'polygon',
  rings: [
    [
      [10, 101],
      [10, 102],
      [11, 102],
      [11, 101],
    ],
    [
      [10.4, 101.4],
      [10.4, 101.6],
      [10.6, 101.6],
      [10.6, 101.4],
    ],
  ],
};
const CONCAVE: GeofenceGeometry = {
  kind: 'polygon',
  rings: [
    [
      [0, 0],
      [0, 4],
      [4, 4],
      [4, 0],
      [2, 2],
    ],
  ],
};
const CLOSED_RING: GeofenceGeometry = {
  kind: 'polygon',
  rings: [
    [
      [10, 101],
      [10, 102],
      [11, 102],
      [11, 101],
      [10, 101],
    ],
  ],
};
const EMPTY: GeofenceGeometry = { kind: 'polygon', rings: [] };
const EMPTY_RING: GeofenceGeometry = { kind: 'polygon', rings: [[]] };
const CIRCLE: GeofenceGeometry = { kind: 'circle', center: [9.45, 101.3], radiusNm: 5 };
const ZERO_CIRCLE: GeofenceGeometry = { kind: 'circle', center: [9.45, 101.3], radiusNm: 0 };

const PIP: Array<[string, GeofenceGeometry, number, number]> = [
  ['square inside', SQUARE, 10.5, 101.5],
  ['square outside', SQUARE, 9.5, 101.5],
  ['square on south edge', SQUARE, 10, 101.5],
  ['square on north edge', SQUARE, 11, 101.5],
  ['square on west edge', SQUARE, 10.5, 101],
  ['square on east edge', SQUARE, 10.5, 102],
  ['square on SW vertex', SQUARE, 10, 101],
  ['square on NE vertex', SQUARE, 11, 102],
  ['hole inside outer outside hole', WITH_HOLE, 10.2, 101.2],
  ['hole inside hole', WITH_HOLE, 10.5, 101.5],
  ['hole on hole edge', WITH_HOLE, 10.4, 101.5],
  ['concave inside', CONCAVE, 1, 2],
  ['concave in notch', CONCAVE, 1, 0.5],
  ['concave at notch vertex', CONCAVE, 2, 2],
  ['closed ring inside', CLOSED_RING, 10.5, 101.5],
  ['closed ring outside', CLOSED_RING, 12, 101.5],
  ['no rings', EMPTY, 10.5, 101.5],
  ['empty ring', EMPTY_RING, 10.5, 101.5],
  ['circle center', CIRCLE, 9.45, 101.3],
  ['circle inside', CIRCLE, 9.5, 101.3],
  ['circle outside', CIRCLE, 9.6, 101.3],
  ['circle just inside radius', CIRCLE, ...movePointAlongBearing(9.45, 101.3, 90, 4.999)],
  ['circle just outside radius', CIRCLE, ...movePointAlongBearing(9.45, 101.3, 90, 5.001)],
  ['zero radius at center', ZERO_CIRCLE, 9.45, 101.3],
  ['zero radius off center', ZERO_CIRCLE, 9.4501, 101.3],
];

write(
  'point_in_geometry.json',
  PIP.map(([name, geometry, lat, lon]) => ({
    name,
    geometry,
    lat,
    lon,
    inside: isPointInsideGeometry(lat, lon, geometry),
  })),
);

write(
  'geometry_centers.json',
  [SQUARE, WITH_HOLE, CONCAVE, CLOSED_RING, EMPTY, EMPTY_RING, CIRCLE].map((geometry) => ({
    geometry,
    center: getGeometryCenter(geometry),
  })),
);

const RINGS: Array<[string, Array<[number, number]>]> = [
  ['empty', []],
  [
    'two points',
    [
      [0, 0],
      [1, 1],
    ],
  ],
  [
    '1 deg square at equator',
    [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ],
  ],
  [
    '1 deg square clockwise',
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
  ],
  ['gulf block', SQUARE.kind === 'polygon' ? SQUARE.rings[0] : []],
  ['closed ring', CLOSED_RING.kind === 'polygon' ? CLOSED_RING.rings[0] : []],
  [
    'triangle',
    [
      [7.1, 100.5],
      [8.2, 101.9],
      [6.9, 102.3],
    ],
  ],
  ['concave', CONCAVE.kind === 'polygon' ? CONCAVE.rings[0] : []],
  [
    'southern hemisphere',
    [
      [-34, 150],
      [-34, 152],
      [-33, 152],
      [-33, 150],
    ],
  ],
];

write(
  'areas.json',
  RINGS.map(([name, ring]) => ({ name, ring, sqKm: computePolygonAreaSqKm(ring) })),
);

const COORDS: Array<[number, number]> = [
  [13.69, 100.7501],
  [-33.8688, 151.2093],
  [51.5074, -0.1278],
  [0, 0],
  [-0.5, -0.5],
  [9.999999999, 99.999999999], // DM/DMS rounding carry (60.000')
  [12.25, 100.125], // exact binary ties
  [7.00005, 101.00005],
  [89.99999, -179.99999],
  [1.5, 2.0083333333],
];
const coordCases: Array<Record<string, unknown>> = [];
for (const [lat, lon] of COORDS) {
  for (const format of ['dd', 'dm', 'dms'] as const) {
    coordCases.push({ lat, lon, format, text: formatCoordinate(lat, lon, format) });
  }
  coordCases.push({ lat, lon, format: 'pair', text: formatCoordPair(lat, lon) });
}
write('coord_formats.json', coordCases);

const GRID: WindGridPayload = {
  source: 'fallback-monsoon',
  fetchedAt: '2026-01-01T00:00:00.000Z',
  bounds: { latMin: 6, latMax: 8, lonMin: 100, lonMax: 103 },
  cols: 4,
  rows: 3,
  points: Array.from({ length: 12 }, (_, i) => ({
    lat: 6 + Math.floor(i / 4),
    lon: 100 + (i % 4),
    speed10mKts: 5 + i,
    dir10mDeg: (i * 37) % 360,
    gust10mKts: 9 + i,
    speed80mKts: 8 + 1.5 * i,
    dir80mDeg: (200 + i * 23) % 360,
  })),
};
const WIND: Array<[WindGridPayload | null, number, number, '10m' | '80m']> = [
  [GRID, 7, 101.5, '10m'],
  [GRID, 7, 101.5, '80m'],
  [GRID, 6, 100, '10m'], // SW corner
  [GRID, 8, 103, '80m'], // NE corner (clamped cell)
  [GRID, 6.37, 102.81, '10m'],
  [GRID, 5.99, 101, '10m'], // out of bounds
  [GRID, 7, 103.01, '10m'], // out of bounds
  [{ ...GRID, points: [] }, 7, 101, '10m'],
  [null, 7, 101, '10m'],
];
write(
  'wind.json',
  WIND.map(([grid, lat, lon, altitudeMode]) => ({
    grid,
    lat,
    lon,
    altitudeMode,
    result: sampleWindAt(grid, lat, lon, altitudeMode),
  })),
);

// Dev DB seed (make db-seed, vtc_api.db.seed): demo reference data only, no fleet or users.
writeFileSync(
  new URL('dev_seed.json', OUT),
  JSON.stringify(
    { facilities: THAILAND_FACILITIES, geofences: INITIAL_GEOFENCES, sectors: SECTOR_PRESETS },
    null,
    2,
  ) + '\n',
);
console.log('dev_seed.json: written');

// Worker simulator (T-202): the seed fleet it ships.
writeFileSync(
  new URL('../apps/worker/src/vtc_worker/seed_fleet.json', import.meta.url),
  JSON.stringify(
    INITIAL_FLEET.map(({ trail: _t, ...a }) => a),
    null,
    2,
  ) + '\n',
);
console.log('apps/worker/src/vtc_worker/seed_fleet.json: written');
