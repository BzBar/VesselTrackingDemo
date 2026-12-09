"""Weather proxies (SPEC FR-8, §6.2), ported from legacy/server.ts fetchOpenMeteoGrid,
fetchOpenMeteoMarine and fetchRainViewerRadar. Payloads match legacy so the current UI works.

Upstream only through safe_fetch (`app.state.fetch`). An unusable answer (egress blocked, non-200,
bad shape, foreign tile host) is logged with a code and replaced by the legacy fallback.
Redis cache: live 10 min, fallback 1 min. Single-flight: one request per feed holds
`weather:{feed}:lock` and calls upstream; the others poll the cache for up to WAIT_S, then answer
with an uncached fallback rather than hang. Legacy `?refresh=1` is dropped: it let any caller
bypass the cache and hammer upstream.
"""

import asyncio
import json
import math
import re
import secrets
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal, NotRequired, TypedDict

import structlog
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, TypeAdapter, ValidationError
from redis.asyncio import Redis

from vtc_api.auth import CurrentUser
from vtc_api.net.safe_fetch import SafeFetchError, SafeResponse
from vtc_api.rbac import Permission, require
from vtc_api.settings import Settings

log = structlog.get_logger("vtc_api.weather")
router = APIRouter(prefix="/weather", tags=["weather"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
Fetch = Callable[..., Awaitable[SafeResponse]]

UPSTREAM_HOSTS = ("api.open-meteo.com", "marine-api.open-meteo.com", "api.rainviewer.com")
LIVE_TTL_S, FALLBACK_TTL_S = 600, 60
FETCH_TIMEOUT_S = 8.0  # upstream total; the lock outlives it so a slow holder keeps it
LOCK_TTL_MS = 10_000
FORECAST_MISSES_PER_MIN = 60  # upstream calls for distinct uncached cells, all clients together
FORECAST_FAIL_TTL_S = 45  # a failing cell is not retried upstream for this long
WAIT_S, POLL_S = 8.5, 0.05  # waiters: bounded, then fallback
MAX_BYTES = 2 * 1024 * 1024
# Only tile URLs on these origins reach the browser, whatever host upstream announces.
DEFAULT_TILE_HOST = "https://tilecache.rainviewer.com"
TILE_HOSTS = frozenset({DEFAULT_TILE_HOST})
TILE_PATH = re.compile(r"/[A-Za-z0-9_/-]+")
RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end"

MARINE_BUOYS = [
    ("buoy-erawan", "Erawan Offshore Buoy", 9.12, 101.36),
    ("buoy-bongkot", "Bongkot North Buoy", 8.05, 102.31),
    ("buoy-arthit", "Arthit Field Buoy", 7.72, 103.05),
    ("buoy-benchamas", "Benchamas FPSO Station", 10.48, 101.24),
    ("buoy-songkhla", "Songkhla Approach Buoy", 7.36, 100.84),
    ("buoy-rayong", "Map Ta Phut Offshore", 12.42, 101.14),
    ("buoy-samui", "Samui Basin Buoy", 9.65, 100.42),
    ("buoy-phuket", "Andaman Phuket Buoy", 7.82, 98.12),
]


# Response shapes: apps/web/src/types/tracking.ts WindGridPayload, MetOceanStation (legacy).
class Bounds(TypedDict):
    latMin: float
    latMax: float
    lonMin: float
    lonMax: float


class WindPoint(TypedDict):
    lat: float
    lon: float
    speed10mKts: float
    dir10mDeg: int
    gust10mKts: float
    speed80mKts: float
    dir80mDeg: int


class WindGrid(TypedDict):
    source: Literal["open-meteo-live", "fallback-monsoon"]
    fetchedAt: str
    bounds: Bounds
    cols: int
    rows: int
    points: list[WindPoint]


class MarineStation(TypedDict):
    id: str
    name: str
    kind: Literal["buoy"]
    lat: float
    lon: float
    waveHeightM: float
    waveDirDeg: int
    wavePeriodS: float
    windWaveHeightM: float
    swellHeightM: float
    seaTempC: float
    summary: str
    sourceAlias: str


class WavePoint(TypedDict):
    lat: float
    lon: float
    heightM: float
    dirDeg: int
    periodS: float


class WaveGrid(TypedDict):
    source: Literal["open-meteo-marine-live", "fallback-sea-state"]
    fetchedAt: str
    bounds: Bounds
    cols: int
    rows: int
    points: list[WavePoint]


class ForecastHour(TypedDict):
    t: int  # unix seconds, UTC: the browser formats it in Asia/Bangkok
    windKts: float | None
    gustKts: float | None
    windDirDeg: int | None
    tempC: float | None
    precipMm: float | None
    waveHeightM: float | None
    wavePeriodS: float | None
    waveDirDeg: int | None
    weatherCode: int | None  # WMO code
    feelsC: float | None
    isDay: bool | None


class Forecast(TypedDict):
    source: Literal["open-meteo"]
    fetchedAt: str
    lat: float
    lon: float
    hours: list[ForecastHour]


class Marine(TypedDict):
    source: Literal["open-meteo-marine-live", "fallback-sea-state"]
    fetchedAt: str
    stations: list[MarineStation]


class Radar(TypedDict):
    available: bool
    tileUrl: str | None
    fetchedAt: str
    frameTime: NotRequired[int]


# Upstream shapes. Bounded finite numbers only: NaN breaks JSON, huge values break Decimal.
Num = Annotated[float, Field(strict=True, allow_inf_nan=False, ge=-1e6, le=1e6)]


class WindCurrent(BaseModel):
    wind_speed_10m: Num | None = None
    wind_direction_10m: Num | None = None
    wind_gusts_10m: Num | None = None


class WindHourly(BaseModel):
    wind_speed_80m: list[Num | None] | None = None
    wind_direction_80m: list[Num | None] | None = None


class WindItem(BaseModel):
    current: WindCurrent | None = None
    hourly: WindHourly | None = None


class MarineCurrent(BaseModel):
    wave_height: Num | None = None
    wave_direction: Num | None = None
    wave_period: Num | None = None
    wind_wave_height: Num | None = None
    swell_wave_height: Num | None = None
    sea_surface_temperature: Num | None = None


class MarineItem(BaseModel):
    current: MarineCurrent | None = None


class HourlyArrays(BaseModel):
    time: list[Annotated[int, Field(strict=True)]]
    wind_speed_10m: list[Num | None] | None = None
    wind_gusts_10m: list[Num | None] | None = None
    wind_direction_10m: list[Num | None] | None = None
    temperature_2m: list[Num | None] | None = None
    precipitation: list[Num | None] | None = None
    wave_height: list[Num | None] | None = None
    wave_period: list[Num | None] | None = None
    wave_direction: list[Num | None] | None = None
    weather_code: list[Num | None] | None = None
    apparent_temperature: list[Num | None] | None = None
    is_day: list[Num | None] | None = None


class HourlyItem(BaseModel):
    hourly: HourlyArrays


class Frame(BaseModel):
    time: Annotated[int, Field(strict=True)]
    path: Annotated[str, Field(strict=True)]


class RadarFrames(BaseModel):
    past: list[Frame] | None = None


class RadarMaps(BaseModel):
    host: Annotated[str, Field(strict=True)] | None = None
    radar: RadarFrames | None = None


WIND_ITEMS = TypeAdapter(list[WindItem])
MARINE_ITEMS = TypeAdapter(list[MarineItem])
RADAR_MAPS = TypeAdapter(RadarMaps)
HOURLY_ITEM = TypeAdapter(HourlyItem)


class Unusable(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


# JS number semantics, so output matches legacy to the digit.
def fixed(x: float, digits: int) -> float:
    """Number(x.toFixed(digits)): exact binary value, ties away from zero."""
    return float(Decimal(x).quantize(Decimal(1).scaleb(-digits), ROUND_HALF_UP))


def js_round(x: float) -> int:
    """Math.round: ties toward +infinity."""
    return math.floor(x + 0.5)


def js_str(x: float) -> str:
    text = repr(float(x))
    return text.removesuffix(".0")


def now_iso() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def either[T](value: T | None, default: T) -> T:
    """JS `value ?? default`."""
    return default if value is None else value


def at[T](values: list[T | None] | None, i: int) -> T | None:
    return values[i] if values is not None and i < len(values) else None


async def get_json[T](fetch: Fetch, url: str, adapter: TypeAdapter[T]) -> T:
    try:
        resp = await fetch(url, total_timeout=FETCH_TIMEOUT_S, max_bytes=MAX_BYTES)
    except SafeFetchError as exc:
        raise Unusable(exc.code.value) from None
    if resp.status_code != 200:
        raise Unusable(f"http_{resp.status_code}")
    try:
        return adapter.validate_json(resp.content)
    except ValidationError:
        raise Unusable("bad_shape") from None


async def cached[P](
    redis: Redis, feed: str, live: Callable[[], Awaitable[P]], fallback: Callable[[], P]
) -> P:
    key, lock = f"weather:{feed}", f"weather:{feed}:lock"
    if (hit := await redis.get(key)) is not None:
        return json.loads(hit)  # type: ignore[no-any-return]
    token = secrets.token_hex(16)
    if await redis.set(lock, token, nx=True, px=LOCK_TTL_MS):
        try:
            if (hit := await redis.get(key)) is not None:  # filled while we raced for the lock
                return json.loads(hit)  # type: ignore[no-any-return]
            try:
                payload, ttl = await live(), LIVE_TTL_S
            except Unusable as exc:
                log.warning("weather_upstream_unusable", feed=feed, code=exc.code)
                payload, ttl = fallback(), FALLBACK_TTL_S
            await redis.set(key, json.dumps(payload), ex=ttl)
            return payload
        finally:  # token check: never delete a lock that expired and was taken by another worker
            await redis.eval(RELEASE, 1, lock, token)
    deadline = time.monotonic() + WAIT_S
    while time.monotonic() < deadline:
        await asyncio.sleep(POLL_S)
        if (hit := await redis.get(key)) is not None:
            return json.loads(hit)  # type: ignore[no-any-return]
    log.warning("weather_wait_timeout", feed=feed)
    return fallback()


def grid(s: Settings) -> list[tuple[float, float]]:
    rows, cols = s.weather_grid_rows, s.weather_grid_cols
    return [
        (
            fixed(
                s.weather_lat_min + (r / (rows - 1)) * (s.weather_lat_max - s.weather_lat_min), 3
            ),
            fixed(
                s.weather_lon_min + (c / (cols - 1)) * (s.weather_lon_max - s.weather_lon_min), 3
            ),
        )
        for r in range(rows)
        for c in range(cols)
    ]


def wind_grid(s: Settings, source: Any, points: list[WindPoint]) -> WindGrid:
    bounds = Bounds(
        latMin=s.weather_lat_min,
        latMax=s.weather_lat_max,
        lonMin=s.weather_lon_min,
        lonMax=s.weather_lon_max,
    )
    return WindGrid(
        source=source,
        fetchedAt=now_iso(),
        bounds=bounds,
        cols=s.weather_grid_cols,
        rows=s.weather_grid_rows,
        points=points,
    )


def wind_fallback(s: Settings) -> WindGrid:
    """Northeast / Gulf monsoon circulation pattern (legacy generateFallbackWindGrid)."""
    points = []
    for lat, lon in grid(s):
        phase = (lat - 5.5) * 0.28 + (lon - 99.0) * 0.22
        base = 11.5 + math.sin(phase) * 4.2 + (2.5 if lat < 10 else 0)
        direction = (55 + math.cos(phase * 0.9) * 24 + 360) % 360
        s10 = fixed(max(4, base), 1)
        points.append(
            WindPoint(
                lat=lat,
                lon=lon,
                speed10mKts=s10,
                dir10mDeg=js_round(direction),
                gust10mKts=fixed(s10 * 1.32, 1),
                speed80mKts=fixed(s10 * 1.24, 1),
                dir80mDeg=js_round((direction + 12) % 360),
            )
        )
    return wind_grid(s, "fallback-monsoon", points)


async def wind_live(fetch: Fetch, s: Settings) -> WindGrid:
    coords = grid(s)
    lats = ",".join(js_str(lat) for lat, _ in coords)
    lons = ",".join(js_str(lon) for _, lon in coords)
    url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={lats}&longitude={lons}"
        "&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m"
        "&hourly=wind_speed_80m,wind_direction_80m&forecast_days=1&wind_speed_unit=kn"
    )
    items = await get_json(fetch, url, WIND_ITEMS)
    if len(items) != len(coords):
        raise Unusable("bad_shape")
    hour = min(23, datetime.now(UTC).hour)
    points = []
    for item, (lat, lon) in zip(items, coords, strict=True):
        cur, hourly = item.current or WindCurrent(), item.hourly or WindHourly()
        s10 = either(cur.wind_speed_10m, 10.0)
        d10 = either(cur.wind_direction_10m, 60.0)
        g10 = either(cur.wind_gusts_10m, s10 * 1.3)
        s80 = either(at(hourly.wind_speed_80m, hour), s10 * 1.2)
        d80 = either(at(hourly.wind_direction_80m, hour), math.fmod(d10 + 10, 360))
        points.append(
            WindPoint(
                lat=lat,
                lon=lon,
                speed10mKts=fixed(s10, 1),
                dir10mDeg=js_round(d10),
                gust10mKts=fixed(g10, 1),
                speed80mKts=fixed(s80, 1),
                dir80mDeg=js_round(d80),
            )
        )
    return wind_grid(s, "open-meteo-live", points)


def station(
    i: int, wave: float, direction: int, period: float, wind_wave: float, swell: float, sst: float
) -> MarineStation:
    sid, name, lat, lon = MARINE_BUOYS[i]
    summary = (
        f"Hm0 {js_str(wave)}m · Swell {js_str(swell)}m · {js_str(period)}s · SST {js_str(sst)}°C"
    )
    return MarineStation(
        id=sid,
        name=name,
        kind="buoy",
        lat=lat,
        lon=lon,
        waveHeightM=wave,
        waveDirDeg=direction,
        wavePeriodS=period,
        windWaveHeightM=wind_wave,
        swellHeightM=swell,
        seaTempC=sst,
        summary=summary,
        sourceAlias="Open-Meteo Marine",
    )


def marine_fallback() -> Marine:
    stations = []
    for i in range(len(MARINE_BUOYS)):
        wave = fixed(0.85 + (i % 4) * 0.25, 2)
        stations.append(
            station(
                i,
                wave,
                (65 + i * 11) % 360,
                fixed(5.2 + (i % 3) * 0.8, 1),
                fixed(wave * 0.72, 2),
                fixed(wave * 0.62, 2),
                fixed(28.8 + (i % 3) * 0.4, 1),
            )
        )
    return Marine(source="fallback-sea-state", fetchedAt=now_iso(), stations=stations)


async def marine_live(fetch: Fetch) -> Marine:
    lats = ",".join(js_str(b[2]) for b in MARINE_BUOYS)
    lons = ",".join(js_str(b[3]) for b in MARINE_BUOYS)
    url = (
        f"https://marine-api.open-meteo.com/v1/marine?latitude={lats}&longitude={lons}"
        "&current=wave_height,wave_direction,wave_period,wind_wave_height,swell_wave_height,"
        "sea_surface_temperature"
    )
    items = await get_json(fetch, url, MARINE_ITEMS)
    if len(items) != len(MARINE_BUOYS):
        raise Unusable("bad_shape")
    stations = []
    for i, item in enumerate(items):
        c = item.current or MarineCurrent()
        wave = fixed(either(c.wave_height, 1.0), 2)
        stations.append(
            station(
                i,
                wave,
                js_round(either(c.wave_direction, 70.0)),
                fixed(either(c.wave_period, 5.6), 1),
                fixed(either(c.wind_wave_height, wave * 0.7), 2),
                fixed(either(c.swell_wave_height, wave * 0.6), 2),
                fixed(either(c.sea_surface_temperature, 29.1), 1),
            )
        )
    return Marine(source="open-meteo-marine-live", fetchedAt=now_iso(), stations=stations)


def wave_fallback(s: Settings) -> WaveGrid:
    """Calm-to-moderate Gulf sea state, deterministic, same grid as wind."""
    points = []
    for lat, lon in grid(s):
        phase = (lat - 5.5) * 0.31 + (lon - 99.0) * 0.19
        points.append(
            WavePoint(
                lat=lat,
                lon=lon,
                heightM=fixed(max(0.3, 1.1 + math.sin(phase) * 0.6), 2),
                dirDeg=js_round((60 + math.cos(phase) * 25 + 360) % 360),
                periodS=fixed(5.6 + math.sin(phase * 0.8) * 1.2, 1),
            )
        )
    return WaveGrid(**{**wind_grid(s, "fallback-sea-state", []), "points": points})  # type: ignore[typeddict-item]


async def wave_live(fetch: Fetch, s: Settings) -> WaveGrid:
    coords = grid(s)
    lats = ",".join(js_str(lat) for lat, _ in coords)
    lons = ",".join(js_str(lon) for _, lon in coords)
    url = (
        f"https://marine-api.open-meteo.com/v1/marine?latitude={lats}&longitude={lons}"
        "&current=wave_height,wave_direction,wave_period"
    )
    items = await get_json(fetch, url, MARINE_ITEMS)
    if len(items) != len(coords):
        raise Unusable("bad_shape")
    points = []
    for item, (lat, lon) in zip(items, coords, strict=True):
        c = item.current or MarineCurrent()  # land cells answer null: 0 m draws no particles
        points.append(
            WavePoint(
                lat=lat,
                lon=lon,
                heightM=fixed(either(c.wave_height, 0.0), 2),
                dirDeg=js_round(either(c.wave_direction, 0.0)),
                periodS=fixed(either(c.wave_period, 0.0), 1),
            )
        )
    return WaveGrid(**{**wind_grid(s, "open-meteo-marine-live", []), "points": points})  # type: ignore[typeddict-item]


def forecast_unavailable() -> Forecast:
    raise HTTPException(502, "weather_forecast_unavailable")


async def forecast_live(fetch: Fetch, lat: float, lon: float) -> Forecast:
    where = f"latitude={js_str(lat)}&longitude={js_str(lon)}&forecast_days=5&timeformat=unixtime"
    main = await get_json(
        fetch,
        f"https://api.open-meteo.com/v1/forecast?{where}&wind_speed_unit=kn"
        "&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,temperature_2m,precipitation"
        ",weather_code,apparent_temperature,is_day",
        HOURLY_ITEM,
    )
    try:  # open sea only: land points answer 400, so waves are simply absent there
        sea = (
            await get_json(
                fetch,
                f"https://marine-api.open-meteo.com/v1/marine?{where}"
                "&hourly=wave_height,wave_period,wave_direction",
                HOURLY_ITEM,
            )
        ).hourly
    except Unusable as exc:
        log.info("weather_marine_forecast_missing", code=exc.code)
        sea = None
    sea_at = {t: i for i, t in enumerate(sea.time)} if sea else {}

    def num(values: list[float | None] | None, i: int | None, digits: int) -> float | None:
        v = at(values, i) if i is not None else None
        return None if v is None else fixed(v, digits)

    def deg(values: list[float | None] | None, i: int | None) -> int | None:
        v = at(values, i) if i is not None else None
        return None if v is None else js_round(v)

    h = main.hourly
    hours = []
    for i, t in enumerate(h.time):
        j = sea_at.get(t)
        day = at(h.is_day, i)
        hours.append(
            ForecastHour(
                t=t,
                windKts=num(h.wind_speed_10m, i, 1),
                gustKts=num(h.wind_gusts_10m, i, 1),
                windDirDeg=deg(h.wind_direction_10m, i),
                tempC=num(h.temperature_2m, i, 1),
                precipMm=num(h.precipitation, i, 1),
                waveHeightM=num(sea.wave_height if sea else None, j, 2),
                wavePeriodS=num(sea.wave_period if sea else None, j, 1),
                waveDirDeg=deg(sea.wave_direction if sea else None, j),
                weatherCode=deg(h.weather_code, i),
                feelsC=num(h.apparent_temperature, i, 1),
                isDay=None if day is None else bool(day),
            )
        )
    if not hours:
        raise Unusable("bad_shape")
    return Forecast(source="open-meteo", fetchedAt=now_iso(), lat=lat, lon=lon, hours=hours)


def radar_fallback() -> Radar:
    return Radar(available=False, tileUrl=None, fetchedAt=now_iso())


async def radar_live(fetch: Fetch) -> Radar:
    maps = await get_json(fetch, "https://api.rainviewer.com/public/weather-maps.json", RADAR_MAPS)
    past = maps.radar.past if maps.radar and maps.radar.past else []
    latest = past[-1] if past else None
    if latest is None or not latest.path:
        return radar_fallback()
    host = maps.host or DEFAULT_TILE_HOST
    if host not in TILE_HOSTS or not TILE_PATH.fullmatch(latest.path):
        raise Unusable("tile_url_not_allowed")
    url = f"{host}{latest.path}/256/{{z}}/{{x}}/{{y}}/2/1_1.png"
    return Radar(available=True, tileUrl=url, fetchedAt=now_iso(), frameTime=latest.time)


@router.get("/wind")
async def wind(request: Request, _: Viewer) -> WindGrid:
    s: Settings = request.app.state.settings
    fetch: Fetch = request.app.state.fetch
    return await cached(
        request.app.state.redis, "wind", lambda: wind_live(fetch, s), lambda: wind_fallback(s)
    )


@router.get("/marine")
async def marine(request: Request, _: Viewer) -> Marine:
    fetch: Fetch = request.app.state.fetch
    return await cached(
        request.app.state.redis, "marine", lambda: marine_live(fetch), marine_fallback
    )


@router.get("/radar")
async def radar(request: Request, _: Viewer) -> Radar:
    fetch: Fetch = request.app.state.fetch
    return await cached(request.app.state.redis, "radar", lambda: radar_live(fetch), radar_fallback)


@router.get("/waves")
async def waves(request: Request, _: Viewer) -> WaveGrid:
    s: Settings = request.app.state.settings
    fetch: Fetch = request.app.state.fetch
    return await cached(
        request.app.state.redis, "waves", lambda: wave_live(fetch, s), lambda: wave_fallback(s)
    )


async def forecast_miss(redis: Redis, fetch: Fetch, key: str, lat: float, lon: float) -> Forecast:
    """Cache miss: bounded upstream use. A recent failure answers 502 without a call; a global
    per-minute budget caps the calls, so varying lat/lon cannot hammer upstream."""
    if await redis.get(f"weather:{key}:failed") is not None:
        raise HTTPException(502, "weather_forecast_unavailable")
    budget = "weather:forecast:budget"
    if await redis.incr(budget) == 1:
        await redis.expire(budget, 60)
    if int(await redis.get(budget) or 0) > FORECAST_MISSES_PER_MIN:
        raise HTTPException(429, "weather_forecast_busy", headers={"Retry-After": "60"})
    try:
        return await forecast_live(fetch, lat, lon)
    except Unusable as exc:
        log.warning("weather_upstream_unusable", feed=key, code=exc.code)
        await redis.set(f"weather:{key}:failed", "1", ex=FORECAST_FAIL_TTL_S)
        raise HTTPException(502, "weather_forecast_unavailable") from None


@router.get("/forecast")
async def forecast(
    request: Request,
    _: Viewer,
    lat: Annotated[float, Query(allow_inf_nan=False)],
    lon: Annotated[float, Query(allow_inf_nan=False)],
) -> Forecast:
    s: Settings = request.app.state.settings
    if not (
        s.weather_lat_min <= lat <= s.weather_lat_max
        and s.weather_lon_min <= lon <= s.weather_lon_max
    ):
        raise HTTPException(422, "weather_forecast_out_of_bounds")  # the configured area only
    fetch: Fetch = request.app.state.fetch
    redis: Redis = request.app.state.redis
    lat, lon = fixed(lat, 1) + 0.0, fixed(lon, 1) + 0.0  # 0.1 deg cell: the cache key, no -0.0
    key = f"forecast:{js_str(lat)}:{js_str(lon)}"
    return await cached(
        redis, key, lambda: forecast_miss(redis, fetch, key, lat, lon), forecast_unavailable
    )
