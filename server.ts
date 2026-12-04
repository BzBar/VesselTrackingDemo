import 'dotenv/config';
import crypto from 'crypto';
import express, {
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 8 * 60 * 60 * 1000;

let claimedCredential: {salt: string; hashHex: string} | null = null;
const revokedJtis = new Set<string>();
const attemptWindows = new Map<string, {count: number; resetAt: number}>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = attemptWindows.get(ip);
  if (!entry || entry.resetAt <= now) {
    attemptWindows.set(ip, {count: 1, resetAt: now + 60_000});
    return false;
  }
  entry.count += 1;
  return entry.count > 12;
}

function hashPasscode(passcode: string): {salt: string; hashHex: string} {
  const salt = crypto.randomBytes(16).toString('hex');
  const hashHex = crypto.scryptSync(passcode, salt, 64).toString('hex');
  return {salt, hashHex};
}

function verifyPasscode(candidate: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass && envPass.length > 0) {
    const a = crypto.createHash('sha256').update(candidate).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  if (!claimedCredential) return false;
  const candidateBuf = crypto.scryptSync(candidate, claimedCredential.salt, 64);
  const storedBuf = Buffer.from(claimedCredential.hashHex, 'hex');
  return (
    candidateBuf.length === storedBuf.length &&
    crypto.timingSafeEqual(candidateBuf, storedBuf)
  );
}

function issueAdminToken(): string {
  const payload = {
    role: 'admin',
    jti: crypto.randomBytes(12).toString('hex'),
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifyAdminToken(
  authHeader: string | undefined,
): {valid: boolean; jti?: string} {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return {valid: false};
  }
  const token = authHeader.slice(7).trim();
  const parts = token.split('.');
  if (parts.length !== 2) return {valid: false};
  const [payloadB64, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return {valid: false};
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as {role?: string; jti?: string; exp?: number};
    if (
      parsed.role !== 'admin' ||
      !parsed.jti ||
      !parsed.exp ||
      parsed.exp < Date.now() ||
      revokedJtis.has(parsed.jti)
    ) {
      return {valid: false};
    }
    return {valid: true, jti: parsed.jti};
  } catch {
    return {valid: false};
  }
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const check = verifyAdminToken(req.headers.authorization);
  if (!check.valid) {
    res.status(401).json({
      ok: false,
      error: 'Admin authentication required.',
    });
    return;
  }
  next();
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

// Thailand + Gulf of Thailand Wind Grid (7x7 = 49 points)
const GRID_COLS = 7;
const GRID_ROWS = 7;
const LAT_MIN = 5.5;
const LAT_MAX = 15.5;
const LON_MIN = 96.5;
const LON_MAX = 105.5;

interface WindGridPayload {
  source: 'open-meteo-live' | 'fallback-monsoon';
  fetchedAt: string;
  bounds: {latMin: number; latMax: number; lonMin: number; lonMax: number};
  cols: number;
  rows: number;
  points: Array<{
    lat: number;
    lon: number;
    speed10mKts: number;
    dir10mDeg: number;
    gust10mKts: number;
    speed80mKts: number;
    dir80mDeg: number;
  }>;
}

let cachedWind: {data: WindGridPayload; expiresAt: number} | null = null;

function buildGridCoordinates(): Array<{lat: number; lon: number}> {
  const coords: Array<{lat: number; lon: number}> = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    const lat = Number(
      (LAT_MIN + (r / (GRID_ROWS - 1)) * (LAT_MAX - LAT_MIN)).toFixed(3),
    );
    for (let c = 0; c < GRID_COLS; c++) {
      const lon = Number(
        (LON_MIN + (c / (GRID_COLS - 1)) * (LON_MAX - LON_MIN)).toFixed(3),
      );
      coords.push({lat, lon});
    }
  }
  return coords;
}

function generateFallbackWindGrid(): WindGridPayload {
  const coords = buildGridCoordinates();
  const points = coords.map(({lat, lon}) => {
    // Realistic Northeast / Gulf monsoon circulation pattern
    const phase = (lat - 5.5) * 0.28 + (lon - 99.0) * 0.22;
    const baseSpeed = 11.5 + Math.sin(phase) * 4.2 + (lat < 10 ? 2.5 : 0);
    const dir = (55 + Math.cos(phase * 0.9) * 24 + 360) % 360;
    const speed10mKts = Number(Math.max(4, baseSpeed).toFixed(1));
    return {
      lat,
      lon,
      speed10mKts,
      dir10mDeg: Math.round(dir),
      gust10mKts: Number((speed10mKts * 1.32).toFixed(1)),
      speed80mKts: Number((speed10mKts * 1.24).toFixed(1)),
      dir80mDeg: Math.round((dir + 12) % 360),
    };
  });
  return {
    source: 'fallback-monsoon',
    fetchedAt: new Date().toISOString(),
    bounds: {
      latMin: LAT_MIN,
      latMax: LAT_MAX,
      lonMin: LON_MIN,
      lonMax: LON_MAX,
    },
    cols: GRID_COLS,
    rows: GRID_ROWS,
    points,
  };
}

function isAllowedExternalUrl(rawUrl: string): {ok: boolean; parsed?: URL; reason?: string} {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {ok: false, reason: 'Only HTTP/HTTPS URLs are allowed.'};
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return {ok: false, reason: 'Private or loopback network hosts are blocked.'};
    }
    return {ok: true, parsed};
  } catch {
    return {ok: false, reason: 'Invalid URL format.'};
  }
}

async function fetchOpenMeteoGrid(): Promise<WindGridPayload> {
  const now = Date.now();
  if (cachedWind && cachedWind.expiresAt > now) {
    return cachedWind.data;
  }

  const coords = buildGridCoordinates();
  const lats = coords.map((p) => p.lat).join(',');
  const lons = coords.map((p) => p.lon).join(',');
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=wind_speed_80m,wind_direction_80m&forecast_days=1&wind_speed_unit=kn`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);

  try {
    const res = await fetch(url, {signal: controller.signal});
    clearTimeout(timer);
    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }
    const raw = (await res.json()) as Array<{
      latitude: number;
      longitude: number;
      current?: {
        wind_speed_10m?: number;
        wind_direction_10m?: number;
        wind_gusts_10m?: number;
      };
      hourly?: {
        wind_speed_80m?: number[];
        wind_direction_80m?: number[];
      };
    }>;

    if (!Array.isArray(raw) || raw.length !== coords.length) {
      throw new Error('Unexpected Open-Meteo grid shape');
    }

    const hourIdx = Math.min(23, new Date().getUTCHours());
    const points = raw.map((item, idx) => {
      const s10 = Number(item.current?.wind_speed_10m ?? 10);
      const d10 = Number(item.current?.wind_direction_10m ?? 60);
      const g10 = Number(item.current?.wind_gusts_10m ?? s10 * 1.3);
      const s80 = Number(item.hourly?.wind_speed_80m?.[hourIdx] ?? s10 * 1.2);
      const d80 = Number(item.hourly?.wind_direction_80m?.[hourIdx] ?? (d10 + 10) % 360);
      return {
        lat: coords[idx].lat,
        lon: coords[idx].lon,
        speed10mKts: Number(s10.toFixed(1)),
        dir10mDeg: Math.round(d10),
        gust10mKts: Number(g10.toFixed(1)),
        speed80mKts: Number(s80.toFixed(1)),
        dir80mDeg: Math.round(d80),
      };
    });

    const payload: WindGridPayload = {
      source: 'open-meteo-live',
      fetchedAt: new Date().toISOString(),
      bounds: {
        latMin: LAT_MIN,
        latMax: LAT_MAX,
        lonMin: LON_MIN,
        lonMax: LON_MAX,
      },
      cols: GRID_COLS,
      rows: GRID_ROWS,
      points,
    };
    cachedWind = {data: payload, expiresAt: now + 10 * 60 * 1000};
    return payload;
  } catch {
    clearTimeout(timer);
    const fallback = generateFallbackWindGrid();
    cachedWind = {data: fallback, expiresAt: now + 60 * 1000};
    return fallback;
  }
}

interface MarineStationPayload {
  id: string;
  name: string;
  kind: 'buoy';
  lat: number;
  lon: number;
  waveHeightM: number;
  waveDirDeg: number;
  wavePeriodS: number;
  windWaveHeightM: number;
  swellHeightM: number;
  seaTempC: number;
  summary: string;
  sourceAlias: string;
}

const MARINE_BUOY_LOCATIONS: Array<{id: string; name: string; lat: number; lon: number}> = [
  {id: 'buoy-erawan', name: 'Erawan Offshore Buoy', lat: 9.12, lon: 101.36},
  {id: 'buoy-bongkot', name: 'Bongkot North Buoy', lat: 8.05, lon: 102.31},
  {id: 'buoy-arthit', name: 'Arthit Field Buoy', lat: 7.72, lon: 103.05},
  {id: 'buoy-benchamas', name: 'Benchamas FPSO Station', lat: 10.48, lon: 101.24},
  {id: 'buoy-songkhla', name: 'Songkhla Approach Buoy', lat: 7.36, lon: 100.84},
  {id: 'buoy-rayong', name: 'Map Ta Phut Offshore', lat: 12.42, lon: 101.14},
  {id: 'buoy-samui', name: 'Samui Basin Buoy', lat: 9.65, lon: 100.42},
  {id: 'buoy-phuket', name: 'Andaman Phuket Buoy', lat: 7.82, lon: 98.12},
];

let cachedMarine: {
  data: {source: string; fetchedAt: string; stations: MarineStationPayload[]};
  expiresAt: number;
} | null = null;

function generateFallbackMarine(): {
  source: string;
  fetchedAt: string;
  stations: MarineStationPayload[];
} {
  const stations: MarineStationPayload[] = MARINE_BUOY_LOCATIONS.map((loc, idx) => {
    const waveHeightM = Number((0.85 + (idx % 4) * 0.25).toFixed(2));
    const swellHeightM = Number((waveHeightM * 0.62).toFixed(2));
    const windWaveHeightM = Number((waveHeightM * 0.72).toFixed(2));
    const wavePeriodS = Number((5.2 + (idx % 3) * 0.8).toFixed(1));
    const waveDirDeg = (65 + idx * 11) % 360;
    const seaTempC = Number((28.8 + (idx % 3) * 0.4).toFixed(1));
    return {
      id: loc.id,
      name: loc.name,
      kind: 'buoy',
      lat: loc.lat,
      lon: loc.lon,
      waveHeightM,
      waveDirDeg,
      wavePeriodS,
      windWaveHeightM,
      swellHeightM,
      seaTempC,
      summary: `Hm0 ${waveHeightM}m · Swell ${swellHeightM}m · ${wavePeriodS}s · SST ${seaTempC}°C`,
      sourceAlias: 'Open-Meteo Marine',
    };
  });
  return {
    source: 'fallback-sea-state',
    fetchedAt: new Date().toISOString(),
    stations,
  };
}

async function fetchOpenMeteoMarine() {
  const now = Date.now();
  if (cachedMarine && cachedMarine.expiresAt > now) {
    return cachedMarine.data;
  }

  const lats = MARINE_BUOY_LOCATIONS.map((b) => b.lat).join(',');
  const lons = MARINE_BUOY_LOCATIONS.map((b) => b.lon).join(',');
  const url = `https://marine-api.open-meteo.com/v1/marine?latitude=${lats}&longitude=${lons}&current=wave_height,wave_direction,wave_period,wind_wave_height,swell_wave_height,sea_surface_temperature`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5500);
  try {
    const res = await fetch(url, {signal: controller.signal});
    clearTimeout(timer);
    if (!res.ok) throw new Error(`Marine HTTP ${res.status}`);
    const raw = (await res.json()) as Array<{
      current?: {
        wave_height?: number;
        wave_direction?: number;
        wave_period?: number;
        wind_wave_height?: number;
        swell_wave_height?: number;
        sea_surface_temperature?: number;
      };
    }>;
    if (!Array.isArray(raw) || raw.length !== MARINE_BUOY_LOCATIONS.length) {
      throw new Error('Unexpected Open-Meteo Marine response');
    }

    const stations: MarineStationPayload[] = MARINE_BUOY_LOCATIONS.map((loc, idx) => {
      const c = raw[idx]?.current ?? {};
      const waveHeightM = Number((c.wave_height ?? 1.0).toFixed(2));
      const waveDirDeg = Math.round(c.wave_direction ?? 70);
      const wavePeriodS = Number((c.wave_period ?? 5.6).toFixed(1));
      const windWaveHeightM = Number((c.wind_wave_height ?? waveHeightM * 0.7).toFixed(2));
      const swellHeightM = Number((c.swell_wave_height ?? waveHeightM * 0.6).toFixed(2));
      const seaTempC = Number((c.sea_surface_temperature ?? 29.1).toFixed(1));
      return {
        id: loc.id,
        name: loc.name,
        kind: 'buoy',
        lat: loc.lat,
        lon: loc.lon,
        waveHeightM,
        waveDirDeg,
        wavePeriodS,
        windWaveHeightM,
        swellHeightM,
        seaTempC,
        summary: `Hm0 ${waveHeightM}m · Swell ${swellHeightM}m · ${wavePeriodS}s · SST ${seaTempC}°C`,
        sourceAlias: 'Open-Meteo Marine',
      };
    });

    const data = {
      source: 'open-meteo-marine-live',
      fetchedAt: new Date().toISOString(),
      stations,
    };
    cachedMarine = {data, expiresAt: now + 10 * 60 * 1000};
    return data;
  } catch {
    clearTimeout(timer);
    const fallback = generateFallbackMarine();
    cachedMarine = {data: fallback, expiresAt: now + 60 * 1000};
    return fallback;
  }
}

let cachedRadar: {
  data: {available: boolean; tileUrl: string | null; fetchedAt: string; frameTime?: number};
  expiresAt: number;
} | null = null;

async function fetchRainViewerRadar() {
  const now = Date.now();
  if (cachedRadar && cachedRadar.expiresAt > now) {
    return cachedRadar.data;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('https://api.rainviewer.com/public/weather-maps.json', {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`RainViewer HTTP ${res.status}`);
    const json = (await res.json()) as {
      host?: string;
      radar?: {past?: Array<{time: number; path: string}>};
    };
    const host = json.host || 'https://tilecache.rainviewer.com';
    const past = json.radar?.past ?? [];
    const latest = past[past.length - 1];
    const data = latest?.path
      ? {
          available: true,
          tileUrl: `${host}${latest.path}/256/{z}/{x}/{y}/2/1_1.png`,
          fetchedAt: new Date().toISOString(),
          frameTime: latest.time,
        }
      : {available: false, tileUrl: null, fetchedAt: new Date().toISOString()};
    cachedRadar = {data, expiresAt: now + 5 * 60 * 1000};
    return data;
  } catch {
    clearTimeout(timer);
    const data = {available: false, tileUrl: null, fetchedAt: new Date().toISOString()};
    cachedRadar = {data, expiresAt: now + 60 * 1000};
    return data;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '2mb'}));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ok: true, timestamp: new Date().toISOString()});
  });

  app.get('/api/admin/status', (req: Request, res: Response) => {
    const envConfigured = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const configured = envConfigured || Boolean(claimedCredential);
    const tokenCheck = verifyAdminToken(req.headers.authorization);
    res.json({
      configured,
      mode: envConfigured ? 'env' : claimedCredential ? 'claimed' : 'unclaimed',
      authenticated: tokenCheck.valid,
    });
  });

  app.post('/api/admin/claim', (req: Request, res: Response) => {
    if (isRateLimited(req.ip || 'unknown')) {
      res.status(429).json({ok: false, error: 'Too many attempts. Please wait a minute.'});
      return;
    }
    if (process.env.ADMIN_PASSCODE?.trim() || claimedCredential) {
      res.status(409).json({
        ok: false,
        error: 'Admin passcode is already configured. Use Admin login instead.',
      });
      return;
    }
    const passcode = String((req.body as {passcode?: unknown})?.passcode ?? '').trim();
    if (passcode.length < 4 || passcode.length > 128) {
      res.status(400).json({
        ok: false,
        error: 'Passcode must be between 4 and 128 characters.',
      });
      return;
    }
    claimedCredential = hashPasscode(passcode);
    const token = issueAdminToken();
    res.json({ok: true, token});
  });

  app.post('/api/admin/login', (req: Request, res: Response) => {
    if (isRateLimited(req.ip || 'unknown')) {
      res.status(429).json({ok: false, error: 'Too many login attempts. Please wait a minute.'});
      return;
    }
    const envConfigured = Boolean(process.env.ADMIN_PASSCODE?.trim());
    if (!envConfigured && !claimedCredential) {
      res.status(409).json({
        ok: false,
        error: 'Admin passcode not yet initialized.',
      });
      return;
    }
    const passcode = String((req.body as {passcode?: unknown})?.passcode ?? '');
    if (!verifyPasscode(passcode)) {
      res.status(401).json({ok: false, error: 'Incorrect Admin passcode.'});
      return;
    }
    const token = issueAdminToken();
    res.json({ok: true, token});
  });

  app.post('/api/admin/logout', (req: Request, res: Response) => {
    const check = verifyAdminToken(req.headers.authorization);
    if (check.valid && check.jti) {
      revokedJtis.add(check.jti);
    }
    res.json({ok: true});
  });

  app.get('/api/weather/thailand-wind', async (req: Request, res: Response) => {
    if (req.query.refresh === '1') {
      cachedWind = null;
    }
    const data = await fetchOpenMeteoGrid();
    res.json(data);
  });

  app.get('/api/weather/thailand-marine', async (req: Request, res: Response) => {
    if (req.query.refresh === '1') {
      cachedMarine = null;
    }
    const data = await fetchOpenMeteoMarine();
    res.json(data);
  });

  app.get('/api/weather/thailand-radar', async (req: Request, res: Response) => {
    if (req.query.refresh === '1') {
      cachedRadar = null;
    }
    const data = await fetchRainViewerRadar();
    res.json(data);
  });

  // Built-in standard AIS JSON demo feed for Gulf of Thailand vessels (Admin only)
  app.get('/api/feeds/demo-ais', requireAdmin, (_req: Request, res: Response) => {
    const vessels = [
      {
        id: 'ais-demo-567901100',
        identifier: '567901100',
        callsign: 'HSZ110',
        name: 'MV Rayong Tender',
        lat: 11.82,
        lon: 101.44,
        speedKts: 13.1,
        headingDeg: 185,
        altitudeFt: 0,
        operator: 'Eastern Gulf Logistics',
        destination: 'BENCHAMAS FPSO',
      },
      {
        id: 'ais-demo-567902200',
        identifier: '567902200',
        callsign: 'HSZ220',
        name: 'MT Songkhla Carrier',
        lat: 7.56,
        lon: 101.18,
        speedKts: 11.4,
        headingDeg: 62,
        altitudeFt: 0,
        operator: 'Southern Marine Energy',
        destination: 'ARTHIT FIELD',
      },
      {
        id: 'ais-demo-567903300',
        identifier: '567903300',
        callsign: 'HSZ330',
        name: 'AHTS Samui Force',
        lat: 9.48,
        lon: 100.74,
        speedKts: 10.2,
        headingDeg: 112,
        altitudeFt: 0,
        operator: 'Gulf Anchor Marine',
        destination: 'ERAWAN CPP',
      },
    ];
    res.json({
      ok: true,
      adapterType: 'ais_demo',
      count: vessels.length,
      tracks: vessels,
      sample: vessels,
    });
  });

  // Live OpenSky / ADS-B v2 / standard REST feed tester & normalizer (Admin only)
  app.post('/api/feeds/test', requireAdmin, async (req: Request, res: Response) => {
    const {adapterType, endpointUrl, authToken} = req.body as {
      adapterType?: string;
      endpointUrl?: string;
      authToken?: string;
    };

    const targetUrl =
      adapterType === 'opensky' && !endpointUrl
        ? 'https://opensky-network.org/api/states/all?lamin=5.5&lomin=96.5&lamax=20.5&lomax=106.0'
        : endpointUrl || '';

    const check = isAllowedExternalUrl(targetUrl);
    if (!check.ok) {
      res.status(400).json({ok: false, error: check.reason});
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const headers: Record<string, string> = {Accept: 'application/json'};
      if (authToken && authToken.trim().length > 0) {
        headers.Authorization = authToken.startsWith('Bearer ')
          ? authToken.trim()
          : `Bearer ${authToken.trim()}`;
      }
      const upstream = await fetch(targetUrl, {headers, signal: controller.signal});
      clearTimeout(timer);
      if (!upstream.ok) {
        res.status(502).json({
          ok: false,
          error: `Upstream API returned HTTP ${upstream.status}`,
        });
        return;
      }
      const json = (await upstream.json()) as unknown;
      const obj =
        json && typeof json === 'object' && !Array.isArray(json)
          ? (json as Record<string, unknown>)
          : null;

      // 1. OpenSky Network schema
      if (obj && Array.isArray(obj.states)) {
        const tracks = (obj.states as Array<Array<unknown>>)
          .filter((s) => typeof s[5] === 'number' && typeof s[6] === 'number')
          .slice(0, 40)
          .map((s, idx) => {
            const icao24 = String(s[0] ?? `osky-${idx}`);
            const callsign = String(s[1] ?? '').trim() || icao24.toUpperCase();
            return {
              id: `osky-${icao24}-${idx}`,
              identifier: icao24,
              callsign,
              name: callsign,
              lon: Number(s[5]),
              lat: Number(s[6]),
              altitudeFt: Math.max(0, Math.round(Number(s[7] ?? 0) * 3.28084)),
              speedKts: Math.max(0, Math.round(Number(s[9] ?? 0) * 1.94384)),
              headingDeg: Math.round(Number(s[10] ?? 0)),
              operator: String(s[2] ?? 'Thailand Airspace'),
              destination: 'THAILAND FIR',
            };
          });
        res.json({
          ok: true,
          adapterType: 'opensky',
          count: tracks.length,
          tracks,
          sample: tracks.slice(0, 3),
        });
        return;
      }

      // 2. ADS-B Exchange v2 / ADSB.lol schema
      if (obj && Array.isArray(obj.ac)) {
        const tracks = (obj.ac as Array<Record<string, unknown>>)
          .filter((a) => typeof a.lat === 'number' && typeof a.lon === 'number')
          .filter(
            (a) =>
              Number(a.lat) >= 4.0 &&
              Number(a.lat) <= 21.5 &&
              Number(a.lon) >= 95.5 &&
              Number(a.lon) <= 107.0,
          )
          .slice(0, 40)
          .map((a, idx) => {
            const hex = String(a.hex ?? `adsb-${idx}`);
            const callsign = String(a.flight ?? '').trim() || hex.toUpperCase();
            return {
              id: `adsb-${hex}-${idx}`,
              identifier: hex,
              callsign,
              name: callsign,
              lat: Number(a.lat),
              lon: Number(a.lon),
              altitudeFt:
                typeof a.alt_baro === 'number' ? Math.max(0, Math.round(a.alt_baro)) : 0,
              speedKts: typeof a.gs === 'number' ? Math.max(0, Math.round(a.gs)) : 0,
              headingDeg:
                typeof a.track === 'number' ? Math.round(a.track) : 0,
              operator: String(a.t ?? 'ADS-B v2'),
              destination: 'GULF SECTOR',
            };
          });
        res.json({
          ok: true,
          adapterType: 'adsb_v2',
          count: tracks.length,
          tracks,
          sample: tracks.slice(0, 3),
        });
        return;
      }

      // 3. Weather Radar Mosaic schema (RainViewer weather-maps.json)
      if (
        obj &&
        typeof obj.host === 'string' &&
        obj.radar &&
        typeof obj.radar === 'object'
      ) {
        const radarObj = obj.radar as {past?: Array<{time?: number; path?: string}>};
        const pastFrames = Array.isArray(radarObj.past) ? radarObj.past : [];
        const latestFrame = pastFrames[pastFrames.length - 1];
        const radarTileUrl =
          latestFrame?.path && obj.host
            ? `${obj.host}${latestFrame.path}/256/{z}/{x}/{y}/2/1_1.png`
            : undefined;
        const stations = [
          {
            id: 'radar-sattahip',
            name: 'Sattahip Coastal Doppler Radar',
            kind: 'radar_station',
            lat: 12.68,
            lon: 100.98,
            radarDbz: 24,
            summary: 'Upper Gulf 240km C-band Doppler coverage',
          },
          {
            id: 'radar-surat',
            name: 'Surat Thani Offshore Radar',
            kind: 'radar_station',
            lat: 9.14,
            lon: 99.33,
            radarDbz: 18,
            summary: 'Central Gulf & Samui approach radar',
          },
          {
            id: 'radar-songkhla',
            name: 'Songkhla Basin Doppler Radar',
            kind: 'radar_station',
            lat: 7.19,
            lon: 100.61,
            radarDbz: 29,
            summary: 'Lower Gulf offshore helideck corridor',
          },
        ];
        res.json({
          ok: true,
          adapterType: 'weather_radar',
          count: stations.length,
          tracks: [],
          metoceanStations: stations,
          radarTileUrl,
          sample: {
            host: obj.host,
            latestFrame,
            radarTileUrl,
          },
        });
        return;
      }

      // 4. Open-Meteo Marine / MetOcean schema
      const marineItems = Array.isArray(json)
        ? (json as Array<Record<string, unknown>>)
        : obj && obj.current && typeof obj.current === 'object'
          ? [obj]
          : null;

      if (
        marineItems &&
        marineItems.length > 0 &&
        marineItems[0]?.current &&
        typeof marineItems[0].current === 'object' &&
        ('wave_height' in (marineItems[0].current as Record<string, unknown>) ||
          'sea_surface_temperature' in
            (marineItems[0].current as Record<string, unknown>))
      ) {
        const stationNames = [
          'Map Ta Phut Approach Buoy',
          'Benchamas FPSO MetOcean',
          'Erawan CPP MetOcean',
          'Bongkot North Buoy',
          'Songkhla Basin MetOcean',
        ];
        const metoceanStations = marineItems
          .map((item, idx) => {
            const lat = Number(item.latitude ?? item.lat);
            const lon = Number(item.longitude ?? item.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
            const cur = item.current as Record<string, unknown>;
            const waveHeightM =
              cur.wave_height !== undefined ? Number(cur.wave_height) : undefined;
            const wavePeriodS =
              cur.wave_period !== undefined ? Number(cur.wave_period) : undefined;
            const seaTempC =
              cur.sea_surface_temperature !== undefined
                ? Number(cur.sea_surface_temperature)
                : undefined;
            const windDirDeg =
              cur.wave_direction !== undefined
                ? Math.round(Number(cur.wave_direction))
                : undefined;
            const parts: string[] = [];
            if (waveHeightM !== undefined && Number.isFinite(waveHeightM)) {
              parts.push(`Hm0 ${waveHeightM.toFixed(2)}m`);
            }
            if (wavePeriodS !== undefined && Number.isFinite(wavePeriodS)) {
              parts.push(`Tp ${wavePeriodS.toFixed(1)}s`);
            }
            if (seaTempC !== undefined && Number.isFinite(seaTempC)) {
              parts.push(`SST ${seaTempC.toFixed(1)}°C`);
            }
            return {
              id: `metocean-${idx}-${lat.toFixed(2)}`,
              name: stationNames[idx] || `MetOcean Station ${idx + 1}`,
              kind: 'buoy',
              lat,
              lon,
              waveHeightM,
              wavePeriodS,
              seaTempC,
              windDirDeg,
              summary: parts.join(' · ') || 'Live MetOcean observation',
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        res.json({
          ok: true,
          adapterType: 'metocean_marine',
          count: metoceanStations.length,
          tracks: [],
          metoceanStations,
          sample: metoceanStations.slice(0, 3),
        });
        return;
      }

      // 5. Generic JSON arrays (tracks / vessels / aircraft / stations / buoys / data / top-level array)
      const candidateList = Array.isArray(json)
        ? (json as Array<Record<string, unknown>>)
        : obj && Array.isArray(obj.tracks)
          ? (obj.tracks as Array<Record<string, unknown>>)
          : obj && Array.isArray(obj.vessels)
            ? (obj.vessels as Array<Record<string, unknown>>)
            : obj && Array.isArray(obj.aircraft)
              ? (obj.aircraft as Array<Record<string, unknown>>)
              : obj && Array.isArray(obj.stations)
                ? (obj.stations as Array<Record<string, unknown>>)
                : obj && Array.isArray(obj.buoys)
                  ? (obj.buoys as Array<Record<string, unknown>>)
                  : obj && Array.isArray(obj.observations)
                    ? (obj.observations as Array<Record<string, unknown>>)
                    : obj && Array.isArray(obj.data)
                      ? (obj.data as Array<Record<string, unknown>>)
                      : [];

      const looksLikeMetOcean =
        adapterType === 'metocean_marine' ||
        adapterType === 'weather_radar' ||
        adapterType === 'metocean' ||
        (obj && (Array.isArray(obj.stations) || Array.isArray(obj.buoys))) ||
        candidateList.some(
          (item) =>
            'wave_height' in item ||
            'waveHeightM' in item ||
            'radarDbz' in item ||
            'dbz' in item ||
            'seaTempC' in item,
        );

      if (looksLikeMetOcean) {
        const metoceanStations = candidateList
          .map((item, idx) => {
            const latVal = Number(item.lat ?? item.latitude ?? item.LAT);
            const lonVal = Number(
              item.lon ?? item.lng ?? item.longitude ?? item.LON,
            );
            if (!Number.isFinite(latVal) || !Number.isFinite(lonVal)) return null;
            const waveHeightM = Number(
              item.waveHeightM ?? item.wave_height ?? NaN,
            );
            const wavePeriodS = Number(
              item.wavePeriodS ?? item.wave_period ?? NaN,
            );
            const seaTempC = Number(
              item.seaTempC ?? item.sea_surface_temperature ?? item.sst ?? NaN,
            );
            const radarDbz = Number(item.radarDbz ?? item.dbz ?? NaN);
            const parts: string[] = [];
            if (Number.isFinite(waveHeightM)) parts.push(`Hm0 ${waveHeightM.toFixed(2)}m`);
            if (Number.isFinite(seaTempC)) parts.push(`SST ${seaTempC.toFixed(1)}°C`);
            if (Number.isFinite(radarDbz)) parts.push(`${radarDbz} dBZ`);
            return {
              id: String(item.id ?? `met-${idx}`),
              name: String(item.name ?? item.station ?? `Station ${idx + 1}`),
              kind: Number.isFinite(radarDbz) ? 'radar_station' : 'metocean',
              lat: latVal,
              lon: lonVal,
              waveHeightM: Number.isFinite(waveHeightM) ? waveHeightM : undefined,
              wavePeriodS: Number.isFinite(wavePeriodS) ? wavePeriodS : undefined,
              seaTempC: Number.isFinite(seaTempC) ? seaTempC : undefined,
              radarDbz: Number.isFinite(radarDbz) ? radarDbz : undefined,
              summary:
                String(item.summary ?? '') ||
                parts.join(' · ') ||
                'MetOcean station',
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
          .slice(0, 40);

        const radarTileUrl =
          obj && typeof (obj.radarTileUrl ?? obj.tileUrl) === 'string'
            ? String(obj.radarTileUrl ?? obj.tileUrl)
            : undefined;

        res.json({
          ok: true,
          adapterType: radarTileUrl ? 'weather_radar' : 'metocean_marine',
          count: metoceanStations.length,
          tracks: [],
          metoceanStations,
          radarTileUrl,
          sample: metoceanStations.length > 0 ? metoceanStations.slice(0, 3) : json,
        });
        return;
      }

      const normalized = candidateList
        .map((item, idx) => {
          const latVal = Number(item.lat ?? item.latitude ?? item.LAT);
          const lonVal = Number(
            item.lon ?? item.lng ?? item.longitude ?? item.LON,
          );
          if (!Number.isFinite(latVal) || !Number.isFinite(lonVal)) return null;
          const id = String(
            item.mmsi ?? item.MMSI ?? item.icao24 ?? item.hex ?? item.id ?? `ext-${idx}`,
          );
          const callsign = String(
            item.callsign ?? item.flight ?? item.CALLSIGN ?? item.name ?? id,
          ).trim();
          const name = String(
            item.name ?? item.ship_name ?? item.SHIPNAME ?? callsign,
          ).trim();
          return {
            id: `custom-${id}-${idx}`,
            identifier: id,
            callsign,
            name,
            lat: latVal,
            lon: lonVal,
            speedKts: Number(item.speedKts ?? item.sog ?? item.gs ?? item.SPEED ?? 0) || 0,
            headingDeg:
              Number(item.headingDeg ?? item.heading ?? item.cog ?? item.track ?? item.COURSE ?? 0) || 0,
            altitudeFt:
              Number(item.altitudeFt ?? item.alt_baro ?? item.altitude ?? 0) || 0,
            operator: String(item.operator ?? 'External JSON'),
            destination: String(item.destination ?? item.DESTINATION ?? 'THAILAND'),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null)
        .slice(0, 40);

      res.json({
        ok: true,
        adapterType: adapterType || 'custom',
        count: normalized.length,
        tracks: normalized,
        sample: normalized.length > 0 ? normalized.slice(0, 3) : json,
      });
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to connect to feed endpoint.',
      });
    }
  });

  // ArcGIS Enterprise REST MapServer / FeatureServer metadata probe (Admin only)
  app.get('/api/arcgis/probe', requireAdmin, async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url ?? '').trim();
    const check = isAllowedExternalUrl(rawUrl);
    if (!check.ok || !check.parsed) {
      res.status(400).json({ok: false, error: check.reason});
      return;
    }

    const probeUrl = new URL(check.parsed.toString());
    if (!probeUrl.searchParams.has('f')) {
      probeUrl.searchParams.set('f', 'pjson');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const upstream = await fetch(probeUrl.toString(), {signal: controller.signal});
      clearTimeout(timer);
      if (!upstream.ok) {
        res.status(502).json({ok: false, error: `ArcGIS REST HTTP ${upstream.status}`});
        return;
      }
      const meta = (await upstream.json()) as Record<string, unknown>;
      if (meta.error) {
        res.status(400).json({
          ok: false,
          error: (meta.error as {message?: string}).message || 'ArcGIS service error',
        });
        return;
      }
      const docInfo = meta.documentInfo as Record<string, unknown> | undefined;
      res.json({
        ok: true,
        serviceName: String(
          meta.mapName || meta.name || docInfo?.Title || 'ArcGIS Service',
        ),
        description: String(meta.serviceDescription || meta.description || ''),
        capabilities: String(meta.capabilities || ''),
        tileInfo: Boolean(meta.tileInfo),
        spatialReference: meta.spatialReference || null,
        layers: Array.isArray(meta.layers)
          ? (meta.layers as Array<{id: number; name: string}>).slice(0, 20)
          : [],
      });
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'ArcGIS service unreachable.',
      });
    }
  });

  // ArcGIS FeatureServer GeoJSON query proxy (reprojected to WGS84 via outSR=4326, Admin only)
  app.get('/api/arcgis/feature', requireAdmin, async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url ?? '').trim();
    const check = isAllowedExternalUrl(rawUrl);
    if (!check.ok || !check.parsed) {
      res.status(400).json({ok: false, error: check.reason});
      return;
    }

    const base = check.parsed.toString().replace(/\/+$/, '');
    const queryUrl = base.includes('/query')
      ? base
      : `${base}/query?where=1%3D1&outFields=*&outSR=4326&f=geojson&resultRecordCount=500`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const upstream = await fetch(queryUrl, {signal: controller.signal});
      clearTimeout(timer);
      if (!upstream.ok) {
        res.status(502).json({ok: false, error: `ArcGIS query HTTP ${upstream.status}`});
        return;
      }
      const geojson = await upstream.json();
      res.json({ok: true, geojson});
    } catch (err) {
      clearTimeout(timer);
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'ArcGIS feature query failed.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`Vessel Tracking(Demo) server listening on http://${HOST}:${PORT}`);
  });
}

startServer();
