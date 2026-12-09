"""aisstream.io messages -> NormalizedTrack (DL-04). Input is already-parsed JSON (no I/O).

Position messages (PositionReport, StandardClassBPositionReport) become tracks; ShipStaticData
only fills `statics` (per MMSI: name, destination, callsign, ship type), which later positions of
that MMSI pick up. The identifier is the MMSI, so the track fuses with every other AIS source.
"""

import math
from collections.abc import MutableMapping
from datetime import UTC, datetime
from typing import Any

from vtc_domain.models import NormalizedTrack

MAX_TEXT = 64  # name, callsign, destination
MAX_STATICS = 10_000  # per source; the oldest MMSI is forgotten first
POSITIONS = ("PositionReport", "StandardClassBPositionReport")
# ITU-R M.1371 navigational status; 9, 10, 13 reserved and 15 "not defined" stay unknown.
NAV_STATUS = {
    0: "Under way using engine", 1: "At anchor", 2: "Not under command",
    3: "Restricted manoeuvrability", 4: "Constrained by her draught", 5: "Moored",
    6: "Aground", 7: "Engaged in fishing", 8: "Under way sailing", 11: "Towing astern",
    12: "Pushing ahead or towing alongside", 14: "AIS-SART active",
}  # fmt: skip


def _num(v: object) -> float | None:
    ok = isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v)
    return float(v) if ok else None  # type: ignore[arg-type]


def _text(v: object) -> str | None:
    # AIS pads with @; the cap bounds what a hostile stream can put in Redis and the UI
    return v.strip().strip("@").strip()[:MAX_TEXT] or None if isinstance(v, str) else None


def normalize_aisstream(
    msg: object, *, source_id: str, statics: MutableMapping[str, dict[str, Any]]
) -> NormalizedTrack | None:
    """A track for a position message, else None (static data is stored in `statics`)."""
    if not isinstance(msg, dict):
        return None
    body = msg.get("Message")
    meta = msg.get("MetaData")
    kind = msg.get("MessageType")
    if (
        not isinstance(body, dict)
        or not isinstance(kind, str)
        or not isinstance(body.get(kind), dict)
    ):
        return None
    data = body[kind]
    mmsi = _num((meta if isinstance(meta, dict) else {}).get("MMSI")) or _num(data.get("UserID"))
    if mmsi is None or not 100_000_000 <= mmsi <= 999_999_999:  # 9 digits; anything else is noise
        return None
    ident = str(int(mmsi))
    if kind == "ShipStaticData":
        known = statics.pop(ident, {})
        if len(statics) >= MAX_STATICS:
            del statics[next(iter(statics))]
        vtype = _num(data.get("Type"))
        statics[ident] = known | {  # 0 = not available
            "name": _text(data.get("Name")), "callsign": _text(data.get("CallSign")),
            "destination": _text(data.get("Destination")),
            "vessel_type": int(vtype) if vtype and 1 <= vtype <= 99 else None,
        }  # fmt: skip
        return None
    if kind not in POSITIONS:
        return None
    lat, lon = _num(data.get("Latitude")), _num(data.get("Longitude"))
    if lat is None or lon is None or abs(lat) > 90 or abs(lon) > 180:  # 91 / 181: not available
        return None
    sog, cog, heading = _num(data.get("Sog")), _num(data.get("Cog")), _num(data.get("TrueHeading"))
    if heading is None or not 0 <= heading < 360:  # 511: not available
        heading = cog if cog is not None and 0 <= cog < 360 else None  # 360: not available
    status = _num(data.get("NavigationalStatus"))
    known = statics.get(ident, {})
    ship_name = _text(meta.get("ShipName")) if isinstance(meta, dict) else None
    return NormalizedTrack(
        source_id=source_id, domain="vessel", identifier=ident, ts=datetime.now(UTC),
        lat=lat, lon=lon, heading_deg=heading,
        speed_kts=sog if sog is not None and 0 <= sog < 102.3 else None,  # 102.3: not available
        nav_status=NAV_STATUS.get(int(status)) if status is not None else None,
        name=known.get("name") or ship_name, callsign=known.get("callsign"),
        destination=known.get("destination"), vessel_type=known.get("vessel_type"),
    )  # fmt: skip
