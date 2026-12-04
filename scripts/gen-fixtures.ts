// Writes packages/fixtures/*.json from the TS originals (SPEC §7). Run: make fixtures
// normalizers.json is hand-written (the TS normalizers live inline in legacy/server.ts) and is not touched.
import { writeFileSync } from 'node:fs';
import { evaluateGeofences, type ZonePresenceState } from '../apps/web/src/utils/geofenceEngine.ts';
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
import type {
  GeofenceGeometry,
  GeofenceRuleType,
  GeofenceTargetMode,
  GeofenceZone,
  TrackAsset,
  WindGridPayload,
} from '../apps/web/src/types/tracking.ts';
import { advanceTracks, resetTracks, trackStore } from '../apps/web/src/stores/tracks.ts';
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

// ---- geofence scenarios ----

const T0 = Date.UTC(2026, 0, 1);
const OUTSIDE: [number, number] = [9.5, 101.5];
const INSIDE: [number, number] = [10.5, 101.5];

const asset = (over: Partial<TrackAsset>): TrackAsset => ({
  id: 'v-1',
  domain: 'vessel',
  identifier: '567000001',
  callsign: 'HSB001',
  name: 'PSV Gulf One',
  assetType: 'PSV',
  fleetGroup: 'PTTEP Offshore Supply',
  lat: OUTSIDE[0],
  lon: OUTSIDE[1],
  speedKts: 10,
  headingDeg: 90,
  altitudeFt: 0,
  navStatus: 'Under way using engine',
  destination: 'ERAWAN CPP',
  etaLabel: '2h',
  operator: 'PTTEP',
  sourceAdapter: 'simulator',
  trail: [],
  waypoints: [],
  waypointIndex: 0,
  baseSpeedKts: 10,
  ...over,
});
// A matches every target mode below; B only matches 'all'.
const ASSETS: Record<'A' | 'B', TrackAsset> = {
  A: asset({}),
  B: asset({
    id: 'h-2',
    domain: 'helicopter',
    identifier: '8840ab',
    callsign: 'HS-HTB',
    name: 'S-92A Songkhla 2',
    assetType: 'S-92A',
    fleetGroup: 'Songkhla Heli Wing',
    altitudeFt: 1500,
  }),
};

const rule = (over: Partial<GeofenceZone>): GeofenceZone => ({
  id: 'r-1',
  name: 'Gulf block',
  description: 'fixture zone',
  geometry: SQUARE,
  source: 'preset',
  ruleType: 'entry_exit',
  targetMode: 'all',
  targetValues: [],
  maxSpeedKts: 12,
  maxLoiterMinutes: 5,
  severity: 'warning',
  enabled: true,
  color: '#ff0000',
  ...over,
});

// A step lists asset updates; each one is merged onto ASSETS[ref] to get the TrackAsset.
type AssetUpdate = { ref: 'A' | 'B'; lat: number; lon: number; speedKts: number };
type Step = { nowMs: number; assets: AssetUpdate[] };
const both = (nowMs: number, [lat, lon]: [number, number], speedKts: number): Step => ({
  nowMs,
  assets: [
    { ref: 'A', lat, lon, speedKts },
    { ref: 'B', lat, lon, speedKts },
  ],
});

// One timeline that exercises entry, cooldown (exactly 18000 ms = not elapsed), loiter at exactly
// the limit, exit and re-entry, for every rule type.
const TIMELINE: Step[] = [
  both(T0, OUTSIDE, 15),
  both(T0 + 1_000, INSIDE, 15), // enter
  both(T0 + 10_000, INSIDE, 15), // inside cooldown
  both(T0 + 19_000, INSIDE, 15), // exactly 18000 ms after alert: cooldown not elapsed
  both(T0 + 19_001, INSIDE, 12.25), // cooldown elapsed; toFixed tie
  both(T0 + 301_000, INSIDE, 15), // dwell exactly 5.0 min since entry
  both(T0 + 310_000, INSIDE, 15),
  both(T0 + 400_000, OUTSIDE, 15), // exit
  both(T0 + 410_000, INSIDE, 5), // re-enter below speed limit
  both(T0 + 430_000, INSIDE, 20),
  both(T0 + 800_000, INSIDE, 20),
];

const TARGETS: Array<[GeofenceTargetMode, string[]]> = [
  ['all', []],
  ['by_type', ['PSV', 'AHTS']],
  ['by_group', ['PTTEP Offshore Supply']],
  ['by_asset_list', ['v-1']],
];
const RULE_TYPES: GeofenceRuleType[] = [
  'exclusion_breach',
  'entry_exit',
  'speed_limit',
  'loiter_limit',
];

type Scenario = { name: string; rules: GeofenceZone[]; steps: Step[] };
const scenarios: Scenario[] = [];
for (const ruleType of RULE_TYPES) {
  for (const [targetMode, targetValues] of TARGETS) {
    scenarios.push({
      name: `${ruleType} / ${targetMode}`,
      rules: [rule({ id: `r-${ruleType}-${targetMode}`, ruleType, targetMode, targetValues })],
      steps: TIMELINE,
    });
  }
}
const spawnInside = [
  both(T0, INSIDE, 8),
  both(T0 + 30_000, INSIDE, 8),
  both(T0 + 60_000, OUTSIDE, 8),
];
scenarios.push(
  {
    name: 'by_asset_list matches identifier',
    rules: [
      rule({ ruleType: 'entry_exit', targetMode: 'by_asset_list', targetValues: ['8840ab'] }),
    ],
    steps: TIMELINE.slice(0, 3),
  },
  {
    name: 'by_asset_list no match',
    rules: [rule({ ruleType: 'entry_exit', targetMode: 'by_asset_list', targetValues: ['nope'] })],
    steps: TIMELINE.slice(0, 3),
  },
  ...RULE_TYPES.map((ruleType) => ({
    name: `${ruleType} spawned inside`,
    rules: [rule({ ruleType, severity: 'critical' as const })],
    steps: spawnInside,
  })),
  {
    name: 'disabled rule',
    rules: [rule({ ruleType: 'exclusion_breach', enabled: false })],
    steps: TIMELINE.slice(0, 3),
  },
  {
    name: 'default limits (no maxSpeedKts / maxLoiterMinutes)',
    rules: [
      rule({ id: 'r-speed', ruleType: 'speed_limit', maxSpeedKts: undefined }),
      rule({ id: 'r-loiter', ruleType: 'loiter_limit', maxLoiterMinutes: undefined }),
    ],
    steps: TIMELINE,
  },
  {
    name: 'fractional limits',
    rules: [
      rule({ id: 'r-speed', ruleType: 'speed_limit', maxSpeedKts: 12.5 }),
      rule({ id: 'r-loiter', ruleType: 'loiter_limit', maxLoiterMinutes: 0.25 }),
    ],
    steps: TIMELINE,
  },
  {
    name: 'circle zone and polygon hole',
    rules: [
      rule({
        id: 'r-circle',
        ruleType: 'entry_exit',
        geometry: { kind: 'circle', center: INSIDE, radiusNm: 3 },
      }),
      rule({ id: 'r-hole', ruleType: 'entry_exit', geometry: WITH_HOLE, severity: 'info' }),
    ],
    steps: [
      both(T0, OUTSIDE, 10),
      both(T0 + 5_000, INSIDE, 10), // inside circle, inside hole (outside polygon)
      both(T0 + 10_000, [10.2, 101.2], 10), // outside circle, inside polygon ring
      both(T0 + 15_000, OUTSIDE, 10),
    ],
  },
);

const scenarioCases = scenarios.map(({ name, rules, steps }) => {
  const presence = new Map<string, ZonePresenceState>();
  return {
    name,
    rules,
    steps: steps.map(({ nowMs, assets }) => {
      const tracks = assets.map(({ ref, ...pos }) => ({ ...ASSETS[ref], ...pos }));
      // Python uses real time: multiplier 1 is the shared behaviour.
      const alerts = evaluateGeofences(tracks, rules, presence, nowMs, 1).map(
        ({ id: _id, ...rest }) => rest,
      );
      return { nowMs, assets, alerts, presence: Object.fromEntries(presence) };
    }),
  };
});
writeFileSync(
  new URL('geofence_scenarios.json', OUT),
  JSON.stringify({ assets: ASSETS, scenarios: scenarioCases }, null, 2) + '\n',
);
console.log(`geofence_scenarios.json: ${scenarioCases.length} cases`);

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

// Worker simulator (T-202): the seed fleet it ships, and the web simulation it must reproduce.
writeFileSync(
  new URL('../apps/worker/src/vtc_worker/seed_fleet.json', import.meta.url),
  JSON.stringify(
    INITIAL_FLEET.map(({ trail: _t, ...a }) => a),
    null,
    2,
  ) + '\n',
);
console.log('apps/worker/src/vtc_worker/seed_fleet.json: written');
const SIM_SNAPSHOTS = [1, 2, 3, 10, 100, 250, 500, 1000, 2000, 3000];
const SIM_TICKS = 3000;
resetTracks();
const simTicks: Array<{ tick: number; tracks: Array<Record<string, number | string>> }> = [];
for (let tick = 1; tick <= SIM_TICKS; tick++) {
  advanceTracks();
  if (SIM_SNAPSHOTS.includes(tick)) {
    simTicks.push({
      tick,
      tracks: trackStore.getState().assets.map(({ id, lat, lon, headingDeg, waypointIndex }) => ({
        id,
        lat,
        lon,
        headingDeg,
        waypointIndex,
      })),
    });
  }
}
write('simulation.json', { simSpeed: trackStore.getState().simSpeed, ticks: simTicks });
