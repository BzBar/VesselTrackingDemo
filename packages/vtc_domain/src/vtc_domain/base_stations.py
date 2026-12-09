"""Base station health JSON (an array of rows) -> station list (DL-11). Pure: no I/O.

Row: `{LocationId, Location, LastUpdate, AgeMins, IsBad, Active}`. AgeMins is negative for
"minutes ago"; without it the age is now - LastUpdate. LastUpdate is read with `time_mode` like
SIMS RECORD_TIME (vtc_domain.sims). Status: red when IsBad, else green up to LATE_AFTER_MIN
minutes and yellow beyond. Rows with Active other than true are hidden.
"""

import math
from datetime import datetime
from typing import Any

from vtc_domain.sims import MAX_TEXT, parse_record_time

LATE_AFTER_MIN = 15
MAX_AGE_MIN = 10**7  # ~19 years: caps absurd ages so int() and the UI stay sane


def normalize_base_stations(
    payload: object, *, time_mode: str, now: datetime
) -> tuple[list[dict[str, Any]], int] | None:
    """(stations, dropped rows), or None when the payload is not an array. Inactive rows are
    hidden, not dropped."""
    if not isinstance(payload, list):
        return None
    stations: list[dict[str, Any]] = []
    dropped = 0
    for row in payload:
        r: dict[str, Any] = row if isinstance(row, dict) else {}
        ident, name = r.get("LocationId"), r.get("Location")
        ts = parse_record_time(r.get("LastUpdate"), time_mode)
        age = r.get("AgeMins")
        if (
            not isinstance(ident, str | int) or isinstance(ident, bool)
            or not isinstance(name, str) or not name.strip()
            or not 0 < len(str(ident)) <= MAX_TEXT or len(name.strip()) > MAX_TEXT
            or ts is None
            or not isinstance(r.get("Active"), bool) or not isinstance(r.get("IsBad"), bool)
        ):  # fmt: skip
            dropped += 1
            continue
        if not r["Active"]:
            continue
        # json.loads accepts 1e999 / NaN: a non-finite AgeMins falls back to the timestamp,
        # so one bad row can never abort the whole poll.
        minutes = min(MAX_AGE_MIN, (
            abs(age)
            if isinstance(age, int | float) and not isinstance(age, bool) and math.isfinite(age)
            else max(0, (now - ts).total_seconds() // 60)
        ))  # fmt: skip
        stations.append({
            "id": str(ident), "name": name.strip(), "lastUpdate": ts.isoformat(),
            "ageMins": int(minutes),
            "status": "red" if r["IsBad"] else "green" if minutes <= LATE_AFTER_MIN else "yellow",
        })  # fmt: skip
    return stations, dropped
