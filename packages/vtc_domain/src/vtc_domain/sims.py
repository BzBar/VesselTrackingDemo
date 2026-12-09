"""SIMS vessel JSON (an array of rows) -> NormalizedTrack (DL-05). Pure: no I/O.

The id is the MMSI (`AIS_ID`), so a SIMS track fuses with aisstream / NMEA for the same vessel.
RECORD_TIME carries an offset the source gets wrong, so `time_mode` says how to read it:
`wallclock_utc` (default: drop the offset, read the clock as UTC), `as_is` (trust the offset) or
`wallclock_tz:<IANA>` (drop the offset, read the clock in that zone).
"""

import math
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from vtc_domain.models import NormalizedTrack

MAX_TEXT = 64
TZ_PREFIX = "wallclock_tz:"


def _zone(mode: str) -> ZoneInfo | None:
    try:
        return ZoneInfo(mode[len(TZ_PREFIX) :]) if mode.startswith(TZ_PREFIX) else None
    except (ZoneInfoNotFoundError, ValueError, OSError):
        return None


def valid_time_mode(mode: object) -> bool:
    return isinstance(mode, str) and (mode in ("wallclock_utc", "as_is") or _zone(mode) is not None)


def parse_record_time(raw: object, mode: str) -> datetime | None:
    """UTC time of a RECORD_TIME string, or None when it is not an ISO 8601 time."""
    if not isinstance(raw, str):
        return None
    try:
        parsed = datetime.fromisoformat(raw.strip())
    except ValueError:
        return None
    if mode == "as_is" and parsed.tzinfo is not None:
        return parsed.astimezone(UTC)
    zone = _zone(mode) or UTC  # naive times and wallclock_utc: the clock reads as UTC
    return parsed.replace(tzinfo=zone).astimezone(UTC)


def _num(v: object) -> float | None:
    ok = isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)
    return float(v) if ok else None  # type: ignore[arg-type]


def _angle(v: object) -> float | None:
    n = _num(v)
    return n if n is not None and 0 <= n < 360 else None


def normalize_sims(
    payload: object, *, source_id: str, time_mode: str
) -> tuple[list[NormalizedTrack], int] | None:
    """(tracks, dropped rows), or None when the payload is not an array."""
    if not isinstance(payload, list):
        return None
    tracks: dict[str, NormalizedTrack] = {}  # the last row per MMSI wins
    dropped = 0
    for row in payload:
        r: dict[str, Any] = row if isinstance(row, dict) else {}
        mmsi, lat, lon = _num(r.get("AIS_ID")), _num(r.get("LATITUDE")), _num(r.get("LONGITUDE"))
        ts = parse_record_time(r.get("RECORD_TIME"), time_mode)
        if (
            mmsi is None or not 100_000_000 <= mmsi <= 999_999_999 or ts is None
            or lat is None or lon is None or abs(lat) > 90 or abs(lon) > 180
        ):  # fmt: skip
            dropped += 1
            continue
        heading = _angle(r.get("ORIENT"))
        if heading is None:
            heading = _angle(r.get("HEADING")) or _angle(r.get("COG"))  # HEADING 0: unknown
        name = r.get("VESSEL_NAME")
        name = name.strip()[:MAX_TEXT] if isinstance(name, str) else ""
        vtype = _num(r.get("SIMS_VESSEL_TYPE"))
        sog = _num(r.get("SOG"))
        tracks[str(int(mmsi))] = NormalizedTrack(
            source_id=source_id, domain="vessel", identifier=str(int(mmsi)), ts=ts, lat=lat,
            lon=lon, heading_deg=heading, speed_kts=sog if sog is not None and sog >= 0 else None,
            name=None if name.lower() in ("", "unknown") else name,
            vessel_type=int(vtype) if vtype is not None and 1 <= vtype <= 99 else None,
            old_data=r.get("isOldData") is True,
        )  # fmt: skip
    return list(tracks.values()), dropped
