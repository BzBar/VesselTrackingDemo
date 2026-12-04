import type {GeofenceGeometry, WindGridPayload} from '../types/tracking.ts';

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_NAUTICAL_MILE = 1.852;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export function haversineDistanceNm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  return haversineDistanceKm(lat1, lon1, lat2, lon2) / KM_PER_NAUTICAL_MILE;
}

export function computeBearingDeg(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dLambda = toRad(lon2 - lon1);
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x =
    Math.cos(phi1) * Math.sin(phi2) -
    Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function pointInRing(lat: number, lon: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][1];
    const yi = ring[i][0];
    const xj = ring[j][1];
    const yj = ring[j][0];

    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function isPointInsideGeometry(
  lat: number,
  lon: number,
  geometry: GeofenceGeometry,
): boolean {
  if (geometry.kind === 'circle') {
    const distNm = haversineDistanceNm(
      lat,
      lon,
      geometry.center[0],
      geometry.center[1],
    );
    return distNm <= geometry.radiusNm;
  }

  if (geometry.rings.length === 0) return false;
  const inOuter = pointInRing(lat, lon, geometry.rings[0]);
  if (!inOuter) return false;
  // Check holes
  for (let i = 1; i < geometry.rings.length; i++) {
    if (pointInRing(lat, lon, geometry.rings[i])) {
      return false;
    }
  }
  return true;
}

export function getGeometryCenter(geometry: GeofenceGeometry): [number, number] {
  if (geometry.kind === 'circle') {
    return geometry.center;
  }
  const ring = geometry.rings[0] ?? [];
  if (ring.length === 0) return [9.5, 101.3];
  let sumLat = 0;
  let sumLon = 0;
  for (const [lat, lon] of ring) {
    sumLat += lat;
    sumLon += lon;
  }
  return [sumLat / ring.length, sumLon / ring.length];
}

export function movePointAlongBearing(
  lat: number,
  lon: number,
  bearingDeg: number,
  distanceNm: number,
): [number, number] {
  const distKm = distanceNm * KM_PER_NAUTICAL_MILE;
  const angularDist = distKm / EARTH_RADIUS_KM;
  const brng = toRad(bearingDeg);
  const lat1 = toRad(lat);
  const lon1 = toRad(lon);

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angularDist) +
      Math.cos(lat1) * Math.sin(angularDist) * Math.cos(brng),
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brng) * Math.sin(angularDist) * Math.cos(lat1),
      Math.cos(angularDist) - Math.sin(lat1) * Math.sin(lat2),
    );

  return [toDeg(lat2), toDeg(lon2)];
}

export function computePolygonAreaSqKm(ring: Array<[number, number]>): number {
  if (ring.length < 3) return 0;
  let areaRad = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const [lat1, lon1] = ring[i];
    const [lat2, lon2] = ring[(i + 1) % n];
    areaRad +=
      toRad(lon2 - lon1) *
      (2 + Math.sin(toRad(lat1)) + Math.sin(toRad(lat2)));
  }
  return Math.abs((areaRad * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2);
}

function formatSingleCoord(
  val: number,
  posHem: string,
  negHem: string,
  format: 'dd' | 'dm' | 'dms',
  padDeg: number,
): string {
  const hem = val >= 0 ? posHem : negHem;
  const abs = Math.abs(val);
  if (format === 'dd') {
    return `${abs.toFixed(4)}°${hem}`;
  }
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  if (format === 'dm') {
    return `${String(deg).padStart(padDeg, '0')}°${minFloat.toFixed(3).padStart(6, '0')}'${hem}`;
  }
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${String(deg).padStart(padDeg, '0')}°${String(min).padStart(2, '0')}'${sec.toFixed(1).padStart(4, '0')}"${hem}`;
}

export function formatCoordinate(
  lat: number,
  lon: number,
  format: 'dd' | 'dm' | 'dms' = 'dd',
): string {
  return `${formatSingleCoord(lat, 'N', 'S', format, 2)}  ${formatSingleCoord(lon, 'E', 'W', format, 3)}`;
}

export function formatCoordPair(lat: number, lon: number): string {
  return formatCoordinate(lat, lon, 'dd');
}

export interface SampledWind {
  u: number; // eastward velocity (kts)
  v: number; // northward velocity (kts)
  speedKts: number;
  dirDeg: number; // meteorological FROM direction (deg)
}

/**
 * Bilinearly interpolates wind vector from the Open-Meteo Thailand grid.
 * Note: Meteorological wind direction is "blowing FROM", so flow vector
 * points toward (dirDeg + 180).
 */
export function sampleWindAt(
  grid: WindGridPayload | null,
  lat: number,
  lon: number,
  altitudeMode: '10m' | '80m',
): SampledWind | null {
  if (!grid || grid.points.length === 0) return null;
  const {latMin, latMax, lonMin, lonMax} = grid.bounds;
  if (lat < latMin || lat > latMax || lon < lonMin || lon > lonMax) {
    return null;
  }

  const fx = ((lon - lonMin) / (lonMax - lonMin)) * (grid.cols - 1);
  const fy = ((lat - latMin) / (latMax - latMin)) * (grid.rows - 1);

  const c0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(fx)));
  const r0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(fy)));
  const tx = fx - c0;
  const ty = fy - r0;

  const vecAt = (r: number, c: number) => {
    const pt = grid.points[r * grid.cols + c];
    const spd = altitudeMode === '80m' ? pt.speed80mKts : pt.speed10mKts;
    const dir = altitudeMode === '80m' ? pt.dir80mDeg : pt.dir10mDeg;
    const flowRad = toRad((dir + 180) % 360);
    return {
      u: spd * Math.sin(flowRad),
      v: spd * Math.cos(flowRad),
    };
  };

  const p00 = vecAt(r0, c0);
  const p10 = vecAt(r0, c0 + 1);
  const p01 = vecAt(r0 + 1, c0);
  const p11 = vecAt(r0 + 1, c0 + 1);

  const u =
    (1 - tx) * (1 - ty) * p00.u +
    tx * (1 - ty) * p10.u +
    (1 - tx) * ty * p01.u +
    tx * ty * p11.u;
  const v =
    (1 - tx) * (1 - ty) * p00.v +
    tx * (1 - ty) * p10.v +
    (1 - tx) * ty * p01.v +
    tx * ty * p11.v;

  const speedKts = Math.hypot(u, v);
  const flowBearing = (toDeg(Math.atan2(u, v)) + 360) % 360;
  const dirDeg = Math.round((flowBearing + 180) % 360);

  return {u, v, speedKts, dirDeg};
}
