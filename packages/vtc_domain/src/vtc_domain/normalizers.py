"""Port of the feed normalizers in legacy/server.ts `/api/feeds/test` (OpenSky, ADS-B v2,
generic JSON).

Input is already-parsed JSON (no I/O). Field coercion follows JS `Number()` / `String()` / `??`
so results match the TS route. Deliberate differences: rows that are not objects/arrays are
skipped (TS throws and fails the whole request), and positions outside [-90, 90] x [-180, 180]
are dropped (TS passes them through). Non-finite numbers become None (TS emits NaN -> null).
"""

import math
import re
from collections.abc import Mapping
from datetime import datetime
from typing import Any, TypeGuard

from vtc_domain._js import js_number_str, js_round
from vtc_domain.models import AssetDomain, NormalizedTrack

MAX_TRACKS = 40  # TS caps each feed test response at 40 tracks
_JS_NUMBER = re.compile(r"[+-]?(Infinity|(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)")
_GENERIC_LIST_KEYS = ("tracks", "vessels", "aircraft", "stations", "buoys", "observations", "data")
_METOCEAN_ITEM_KEYS = ("wave_height", "waveHeightM", "radarDbz", "dbz", "seaTempC")


def _is_num(v: object) -> TypeGuard[float]:
    """typeof v === 'number'"""
    return isinstance(v, int | float) and not isinstance(v, bool)


def _num(v: object) -> float:
    """Number(v); None stands for `undefined` because callers coalesce null first."""
    if isinstance(v, bool) or _is_num(v):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if not s:
            return 0.0
        return float(s.replace("Infinity", "inf")) if _JS_NUMBER.fullmatch(s) else math.nan
    return math.nan


def _str(v: object) -> str:
    """String(v) for JSON scalars."""
    if isinstance(v, bool):
        return "true" if v else "false"
    if _is_num(v) and math.isfinite(v):
        return js_number_str(v)
    return str(v)


def _co(*vals: object) -> object:
    """a ?? b ?? ...: JSON null and a missing key are both None here."""
    return next((v for v in vals if v is not None), None)


def _at(row: list[Any], i: int) -> object:
    return row[i] if i < len(row) else None


def _finite(x: float) -> float | None:
    return x if math.isfinite(x) else None


def _max0(x: float) -> float | None:
    """Math.max(0, x), with NaN -> None."""
    return max(0.0, x) if math.isfinite(x) else None


def _valid_pos(lat: float, lon: float) -> bool:
    return math.isfinite(lat) and math.isfinite(lon) and abs(lat) <= 90 and abs(lon) <= 180


def _list_at(payload: object, key: str) -> list[Any] | None:
    value = payload.get(key) if isinstance(payload, Mapping) else None
    return value if isinstance(value, list) else None


def normalize_opensky(
    payload: object, *, source_id: str, ts: datetime, limit: int = MAX_TRACKS
) -> list[NormalizedTrack]:
    """OpenSky `/states/all`. Row: [icao24, callsign, origin_country, _, _, lon, lat,
    baro_altitude (m), on_ground, velocity (m/s), true_track, ...]."""
    rows = [
        s
        for s in _list_at(payload, "states") or []
        if isinstance(s, list) and _is_num(_at(s, 5)) and _is_num(_at(s, 6))
    ][:limit]
    tracks: list[NormalizedTrack] = []
    for idx, s in enumerate(rows):
        lat, lon = float(s[6]), float(s[5])
        if not _valid_pos(lat, lon):
            continue
        icao24 = _str(_co(s[0], f"osky-{idx}"))
        callsign = _str(_co(_at(s, 1), "")).strip() or icao24.upper()
        tracks.append(
            NormalizedTrack(
                source_id=source_id,
                domain="helicopter",
                identifier=icao24,
                ts=ts,
                lat=lat,
                lon=lon,
                altitude_ft=_max0(js_round(_num(_co(_at(s, 7), 0)) * 3.28084)),
                speed_kts=_max0(js_round(_num(_co(_at(s, 9), 0)) * 1.94384)),
                heading_deg=_finite(js_round(_num(_co(_at(s, 10), 0)))),
                callsign=callsign,
                name=callsign,
                destination="THAILAND FIR",
            )
        )
    return tracks


def normalize_adsb_v2(
    payload: object, *, source_id: str, ts: datetime, limit: int = MAX_TRACKS
) -> list[NormalizedTrack]:
    """ADS-B Exchange v2 / ADSB.lol `{"ac": [...]}`, limited to the Thailand box as in TS."""
    rows = [
        a
        for a in _list_at(payload, "ac") or []
        if isinstance(a, Mapping)
        and _is_num(a.get("lat"))
        and _is_num(a.get("lon"))
        and 4.0 <= a["lat"] <= 21.5
        and 95.5 <= a["lon"] <= 107.0
    ][:limit]
    tracks: list[NormalizedTrack] = []
    for idx, a in enumerate(rows):
        hex_id = _str(_co(a.get("hex"), f"adsb-{idx}"))
        callsign = _str(_co(a.get("flight"), "")).strip() or hex_id.upper()
        alt, gs, track = a.get("alt_baro"), a.get("gs"), a.get("track")
        tracks.append(
            NormalizedTrack(
                source_id=source_id,
                domain="helicopter",
                identifier=hex_id,
                ts=ts,
                lat=float(a["lat"]),
                lon=float(a["lon"]),
                altitude_ft=_max0(js_round(alt)) if _is_num(alt) else 0,
                speed_kts=_max0(js_round(gs)) if _is_num(gs) else 0,
                heading_deg=_finite(js_round(track)) if _is_num(track) else 0,
                callsign=callsign,
                name=callsign,
                destination="GULF SECTOR",
            )
        )
    return tracks


def _looks_like_metocean(payload: object, items: list[Any]) -> bool:
    """MetOcean shapes the TS route handles before (or instead of) generic tracks."""
    first_current = items[0].get("current") if items and isinstance(items[0], Mapping) else None
    if isinstance(first_current, Mapping) and (
        "wave_height" in first_current or "sea_surface_temperature" in first_current
    ):
        return True  # Open-Meteo marine
    if _list_at(payload, "stations") is not None or _list_at(payload, "buoys") is not None:
        return True
    return any(
        isinstance(item, Mapping) and any(k in item for k in _METOCEAN_ITEM_KEYS) for item in items
    )


def normalize_generic_json(
    payload: object, *, source_id: str, ts: datetime, domain: AssetDomain
) -> list[NormalizedTrack]:
    """Top-level array or the first array under tracks/vessels/aircraft/.../data."""
    items: list[Any] = (
        payload
        if isinstance(payload, list)
        else next((v for k in _GENERIC_LIST_KEYS if (v := _list_at(payload, k)) is not None), [])
    )
    if _looks_like_metocean(payload, items):
        return []
    tracks: list[NormalizedTrack] = []
    for idx, item in enumerate(items):
        if not isinstance(item, Mapping):
            continue
        g = item.get
        lat = _num(_co(g("lat"), g("latitude"), g("LAT")))
        lon = _num(_co(g("lon"), g("lng"), g("longitude"), g("LON")))
        if not _valid_pos(lat, lon):
            continue
        ident = _str(_co(g("mmsi"), g("MMSI"), g("icao24"), g("hex"), g("id"), f"ext-{idx}"))
        callsign = _str(_co(g("callsign"), g("flight"), g("CALLSIGN"), g("name"), ident)).strip()
        name = _str(_co(g("name"), g("ship_name"), g("SHIPNAME"), callsign)).strip()

        def num_or_0(*keys: str, g: Any = g) -> float | None:
            v = _num(_co(*(g(k) for k in keys), 0))
            return 0.0 if math.isnan(v) else _finite(v)  # `Number(x) || 0`, Infinity -> None

        tracks.append(
            NormalizedTrack(
                source_id=source_id,
                domain=domain,
                identifier=ident,
                ts=ts,
                lat=lat,
                lon=lon,
                speed_kts=num_or_0("speedKts", "sog", "gs", "SPEED"),
                heading_deg=num_or_0("headingDeg", "heading", "cog", "track", "COURSE"),
                altitude_ft=num_or_0("altitudeFt", "alt_baro", "altitude"),
                callsign=callsign,
                name=name,
                destination=_str(_co(g("destination"), g("DESTINATION"), "THAILAND")),
            )
        )
        if len(tracks) == MAX_TRACKS:
            break
    return tracks
