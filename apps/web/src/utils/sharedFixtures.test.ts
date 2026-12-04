// Runs packages/fixtures (SPEC §7) against the TS originals; pytest runs the same files.
// Tolerance: distances (km, nm), bearings, moved points, centers, wind abs 1e-9;
// areas rel 1e-9; booleans, strings, alerts (minus random id) and presence state exact.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type {
  GeofenceGeometry,
  GeofenceZone,
  TrackAsset,
  WindGridPayload,
} from '../types/tracking.ts';
import { evaluateGeofences, type ZonePresenceState } from './geofenceEngine.ts';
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
} from './spatialMath.ts';

const load = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`../../../../packages/fixtures/${name}`, import.meta.url), 'utf8'),
  ) as T;

const ABS = 1e-9;
const close = (got: number, want: number, rel = 0): void => {
  expect(Math.abs(got - want)).toBeLessThanOrEqual(Math.max(ABS, rel * Math.abs(want)));
};

type Pair = { lat1: number; lon1: number; lat2: number; lon2: number };

describe('spatial fixtures', () => {
  it.each(load<Array<Pair & { km: number; nm: number }>>('distances.json'))('distance %j', (c) => {
    close(haversineDistanceKm(c.lat1, c.lon1, c.lat2, c.lon2), c.km);
    close(haversineDistanceNm(c.lat1, c.lon1, c.lat2, c.lon2), c.nm);
  });

  it.each(load<Array<Pair & { deg: number }>>('bearings.json'))('bearing %j', (c) => {
    close(computeBearingDeg(c.lat1, c.lon1, c.lat2, c.lon2), c.deg);
  });

  type Move = {
    lat: number;
    lon: number;
    bearingDeg: number;
    distanceNm: number;
    result: [number, number];
  };
  it.each(load<Move[]>('moves.json'))('move %j', (c) => {
    const [lat, lon] = movePointAlongBearing(c.lat, c.lon, c.bearingDeg, c.distanceNm);
    close(lat, c.result[0]);
    close(lon, c.result[1]);
  });

  type Pip = {
    name: string;
    geometry: GeofenceGeometry;
    lat: number;
    lon: number;
    inside: boolean;
  };
  it.each(load<Pip[]>('point_in_geometry.json'))('point in geometry: $name', (c) => {
    expect(isPointInsideGeometry(c.lat, c.lon, c.geometry)).toBe(c.inside);
  });

  type Center = { geometry: GeofenceGeometry; center: [number, number] };
  it.each(load<Center[]>('geometry_centers.json'))('center %#', (c) => {
    const [lat, lon] = getGeometryCenter(c.geometry);
    close(lat, c.center[0]);
    close(lon, c.center[1]);
  });

  type Area = { name: string; ring: Array<[number, number]>; sqKm: number };
  it.each(load<Area[]>('areas.json'))('area: $name', (c) => {
    close(computePolygonAreaSqKm(c.ring), c.sqKm, 1e-9);
  });

  type Coord = { lat: number; lon: number; format: 'dd' | 'dm' | 'dms' | 'pair'; text: string };
  it.each(load<Coord[]>('coord_formats.json'))('coord $lat $lon $format', (c) => {
    const text =
      c.format === 'pair'
        ? formatCoordPair(c.lat, c.lon)
        : formatCoordinate(c.lat, c.lon, c.format);
    expect(text).toBe(c.text);
  });

  type Wind = {
    grid: WindGridPayload | null;
    lat: number;
    lon: number;
    altitudeMode: '10m' | '80m';
    result: { u: number; v: number; speedKts: number; dirDeg: number } | null;
  };
  it.each(load<Wind[]>('wind.json'))('wind %#', (c) => {
    const got = sampleWindAt(c.grid, c.lat, c.lon, c.altitudeMode);
    if (c.result === null) {
      expect(got).toBeNull();
      return;
    }
    expect(got).not.toBeNull();
    close(got!.u, c.result.u);
    close(got!.v, c.result.v);
    close(got!.speedKts, c.result.speedKts);
    expect(got!.dirDeg).toBe(c.result.dirDeg);
  });
});

type AssetUpdate = { ref: 'A' | 'B'; lat: number; lon: number; speedKts: number };
type Scenarios = {
  assets: Record<'A' | 'B', TrackAsset>;
  scenarios: Array<{
    name: string;
    rules: GeofenceZone[];
    steps: Array<{
      nowMs: number;
      assets: AssetUpdate[];
      alerts: unknown[];
      presence: Record<string, ZonePresenceState>;
    }>;
  }>;
};
const geofence = load<Scenarios>('geofence_scenarios.json');

describe('geofence fixtures', () => {
  it.each(geofence.scenarios)('$name', ({ rules, steps }) => {
    const presence = new Map<string, ZonePresenceState>();
    for (const step of steps) {
      const tracks = step.assets.map(({ ref, ...pos }) => ({ ...geofence.assets[ref], ...pos }));
      const alerts = evaluateGeofences(tracks, rules, presence, step.nowMs, 1);
      expect(alerts.map(({ id: _id, ...rest }) => rest)).toEqual(step.alerts);
      expect(Object.fromEntries(presence)).toEqual(step.presence);
    }
  });
});
