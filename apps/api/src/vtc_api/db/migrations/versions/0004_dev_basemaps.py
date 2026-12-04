"""dev basemaps (development profile only)

Revision ID: 0004
Revises: 0003
Create Date: 2026-12-05

T-304. Inserts OSM, CARTO Voyager/Dark and Esri Ocean when APP_PROFILE is exactly
"development" (compose.dev.yml pins it), so `make up` has basemaps. Any other or unset profile:
no-op, so enterprise_test/production never get public tile hosts. Idempotent: fixed ids (same as
seed.py), and a theme's default is set only if that theme has none. Frozen copy of seed.py.
"""

import os
import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import insert

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NAMESPACE = uuid.UUID("5f0c8a52-6d0e-4a54-9a1e-7c1d2b3e4f50")  # seed.py seed_id
CARTO = "&copy; OpenStreetMap &copy; CARTO"
ESRI_OCEAN = "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer"
# key, label, kind, url, attribution, theme, default
ROWS = [
    (
        "osm_standard",
        "OpenStreetMap",
        "xyz",
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        "&copy; OpenStreetMap contributors",
        None,
        False,
    ),
    (
        "carto_voyager",
        "CARTO Voyager",
        "xyz",
        "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
        CARTO,
        "light",
        True,
    ),
    (
        "carto_dark",
        "CARTO Dark",
        "xyz",
        "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
        CARTO,
        "dark",
        True,
    ),
    (
        "esri_ocean",
        "Esri Ocean",
        "arcgis_mapserver",
        ESRI_OCEAN,
        "&copy; Esri, GEBCO, NOAA",
        None,
        False,
    ),
]
basemaps = sa.table(
    "basemaps",
    *(sa.column(c) for c in ("id", "label", "kind", "url", "attribution", "theme", "is_default")),
)


def upgrade() -> None:
    if os.environ.get("APP_PROFILE") != "development":
        return
    fields = ("label", "kind", "url", "attribution", "theme")
    values = [
        {"id": uuid.uuid5(NAMESPACE, key), **dict(zip(fields, rest, strict=True))}
        for key, *rest, _ in ROWS
    ]
    op.execute(insert(basemaps).values(values).on_conflict_do_nothing())
    for key, *_, theme, default in ROWS:
        if default:
            op.get_bind().execute(
                sa.text(
                    "UPDATE basemaps SET is_default = true WHERE id = :id AND NOT EXISTS"
                    " (SELECT 1 FROM basemaps WHERE is_default AND theme IS NOT DISTINCT FROM :t)"
                ),
                {"id": uuid.uuid5(NAMESPACE, key), "t": theme},
            )


def downgrade() -> None:
    pass  # dev rows may be edited by then: leave them
