"""Default vessel type rules (DL-09): AIS ship type code ranges (ITU-R M.1371) -> name, colour.

Seeds `vessel_type_rules` (local seed, db-seed, "reset to defaults"); migration 0010 freezes its own
copy. Every default uses the Ship symbol; colour tells the types apart (mid-tones that keep
contrast on both the light and the dark basemap).
"""

import uuid

SYMBOLS = ("ship", "barge", "rig", "tanker", "fso")
DEFAULT_COLOUR = "#64748B"
DEFAULT_SYMBOL = "ship"

DEFAULTS: tuple[tuple[str, list[list[int]], str], ...] = (
    ("Fishing", [[30, 30]], "#0D9488"),
    ("Tug/Towing", [[31, 32], [52, 52]], "#C026D3"),
    ("Special craft", [[33, 35], [50, 51], [53, 59]], "#DB2777"),
    ("Pleasure/Sailing", [[36, 37]], "#CA8A04"),
    ("High-speed", [[40, 49]], "#9333EA"),
    ("Passenger", [[60, 69]], "#2563EB"),
    ("Cargo", [[70, 79]], "#16A34A"),
    ("Tanker", [[80, 89]], "#EA580C"),
    ("Other", [[20, 29], [38, 39], [90, 99]], "#64748B"),
    ("Unknown", [[0, 19]], "#94A3B8"),
)


def default_rows() -> list[dict[str, object]]:
    """The defaults as `vessel_type_rules` column dicts (fresh ids, `position` = list order)."""
    return [
        {"id": uuid.uuid4(), "name": n, "ranges": r, "colour": c, "symbol": "ship", "position": i}
        for i, (n, r, c) in enumerate(DEFAULTS)
    ]
