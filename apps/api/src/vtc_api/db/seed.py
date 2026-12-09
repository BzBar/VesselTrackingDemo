"""Dev seed (`make db-seed`): facilities, the 4 demo geofences, sector bookmarks (shared) and
dev basemaps, and a disabled `Simulator (seed fleet)` source (T-202: enable it in the sources
tab; the worker runs it only with FEATURE_SIMULATOR on). No users, no fleet.
Idempotent: fixed ids, conflicts are skipped.

Data comes from packages/fixtures/dev_seed.json (`make fixtures`, from thailandFleetSeed.ts).
"""

import asyncio
import json
import os
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy import Executable, exists, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.orm import aliased
from vtc_domain.models import CircleGeometry, GeofenceZone, LatLon

from vtc_api.db import database_url
from vtc_api.db.models import (
    Base,
    Basemap,
    Bookmark,
    DataSource,
    Facility,
    Geofence,
    VesselTypeRule,
)
from vtc_api.db.vessel_type_defaults import default_rows

# shortcut: repo-relative path, works from a source checkout only (dev seed is never run in images).
FIXTURE = Path(__file__).resolve().parents[5] / "packages/fixtures/dev_seed.json"
NAMESPACE = uuid.UUID("5f0c8a52-6d0e-4a54-9a1e-7c1d2b3e4f50")
# Dev only (SPEC §5.6, §5.10); production uses the internal ArcGIS MapServer. Migration 0004
# holds a frozen copy for `make up` (APP_PROFILE=development): change both if this changes.
# CARTO needs an API key now (watermark tiles): still listed, no longer the default.
ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services"
# (key, label, kind, url, attribution, theme). DEFAULTS: made default only if the theme has none.
BASEMAPS = [
    (
        "osm_standard",
        "OpenStreetMap",
        "xyz",
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        "&copy; OpenStreetMap contributors",
        None,
    ),
    (
        "esri_light",
        "Esri World Light Gray",
        "arcgis_mapserver",
        f"{ESRI}/Canvas/World_Light_Gray_Base/MapServer",
        "Tiles &copy; Esri, HERE, Garmin, OpenStreetMap contributors",
        "light",
    ),
    (
        "esri_dark",
        "Esri World Dark Gray",
        "arcgis_mapserver",
        f"{ESRI}/Canvas/World_Dark_Gray_Base/MapServer",
        "Tiles &copy; Esri, HERE, Garmin, OpenStreetMap contributors",
        "dark",
    ),
    (
        "esri_imagery",
        "Esri World Imagery",
        "arcgis_mapserver",
        f"{ESRI}/World_Imagery/MapServer",
        "Tiles &copy; Esri, Maxar, Earthstar Geographics",
        None,
    ),
    (
        "carto_voyager",
        "CARTO Voyager",
        "xyz",
        "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
        "&copy; OpenStreetMap &copy; CARTO",
        "light",
    ),
    (
        "carto_dark",
        "CARTO Dark",
        "xyz",
        "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
        "&copy; OpenStreetMap &copy; CARTO",
        "dark",
    ),
    (
        "esri_ocean",
        "Esri Ocean",
        "arcgis_mapserver",
        "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer",
        "&copy; Esri, GEBCO, NOAA",
        None,
    ),
]
DEFAULTS = ["esri_light", "esri_dark"]
CARTO_DEFAULTS = ["carto_voyager", "carto_dark"]


def seed_id(key: str) -> uuid.UUID:
    return uuid.uuid5(NAMESPACE, key)


def wkt_point(lat_lon: LatLon) -> str:
    return f"SRID=4326;POINT({lat_lon[1]} {lat_lon[0]})"


def geofence_row(zone: GeofenceZone) -> dict[str, Any]:
    geometry, radius = zone.geometry, None
    if isinstance(geometry, CircleGeometry):
        geom, radius = wkt_point(geometry.center), geometry.radius_nm
    else:
        rings = ", ".join(
            "(" + ", ".join(f"{lon} {lat}" for lat, lon in ring) + ")" for ring in geometry.rings
        )
        geom = f"SRID=4326;POLYGON({rings})"
    fields = zone.model_dump(exclude={"id", "geometry", "style"})
    fields["style"] = zone.style.model_dump(by_alias=True)
    return {"id": seed_id(zone.id), "geom": geom, "radius_nm": radius, **fields}


def rows(data: dict[str, Any]) -> dict[type[Base], list[dict[str, Any]]]:
    return {
        Facility: [
            {
                "id": seed_id(f["id"]),
                "name": f["name"],
                "kind": f["kind"],
                "geom": wkt_point((f["lat"], f["lon"])),
                "operator": f["operator"],
            }
            for f in data["facilities"]
        ],
        Geofence: [geofence_row(GeofenceZone.model_validate(g)) for g in data["geofences"]],
        Bookmark: [
            {
                "id": seed_id(s["id"]),
                "owner_id": None,  # shared
                "label": s["label"],
                "center": wkt_point(s["center"]),
                "zoom": s["zoom"],
            }
            for s in data["sectors"]
        ],
        # Disabled by default: a developer opts in (sources tab), so `make db-seed` starts no feed.
        DataSource: [
            {
                "id": seed_id("simulator-seed-fleet"),
                "alias": "Simulator (seed fleet)",
                "adapter_kind": "simulator",
                "domain": "vessel",  # required column; the seed fleet also has helicopters
                "config": {"mode": "seed"},
                "enabled": False,
            }
        ],
    }


def basemap_statements(insert: Any = insert) -> list[Executable]:
    """Insert the dev basemaps (fixed ids, conflicts skipped), then make each `DEFAULTS` entry its
    theme's default unless that theme already has one (one default per theme, basemaps.py)."""
    fields = ("label", "kind", "url", "attribution", "theme")
    values = [{"id": seed_id(k), **dict(zip(fields, rest, strict=True))} for k, *rest in BASEMAPS]
    themes = {k: t for k, *_, t in BASEMAPS}
    other = aliased(Basemap)
    return [
        insert(Basemap).values(values).on_conflict_do_nothing(),
        *(
            update(Basemap)
            .where(
                Basemap.id == seed_id(key),
                ~exists().where(other.is_default, other.theme.is_not_distinct_from(themes[key])),
            )
            .values(is_default=True)
            for key in DEFAULTS
        ),
    ]


async def replace_carto_defaults(url: str) -> None:
    """Existing local SQLite file seeded before the keyless defaults: swap the CARTO defaults for
    Esri once (marker: the Esri dark row exists), so a later manual choice is left alone."""
    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            if (
                await conn.execute(select(Basemap.id).where(Basemap.id == seed_id("esri_dark")))
            ).first():
                return
            await conn.execute(
                update(Basemap)
                .where(Basemap.id.in_([seed_id(k) for k in CARTO_DEFAULTS]))
                .values(is_default=False)
            )
            for stmt in basemap_statements(sqlite_insert):
                await conn.execute(stmt)
    finally:
        await engine.dispose()


async def seed(url: str) -> None:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    engine = create_async_engine(url)
    upsert = sqlite_insert if engine.dialect.name == "sqlite" else insert  # profile local: SQLite
    try:
        async with engine.begin() as conn:
            for model, values in rows(data).items():
                await conn.execute(upsert(model).values(values).on_conflict_do_nothing())
            for stmt in basemap_statements(upsert):
                await conn.execute(stmt)
            # random ids: seed only an empty table, or every run adds the defaults again
            if not (await conn.execute(select(VesselTypeRule.id).limit(1))).first():
                await conn.execute(upsert(VesselTypeRule).values(default_rows()))
    finally:
        await engine.dispose()


def main() -> None:
    if os.environ.get("APP_PROFILE") == "production":
        raise SystemExit("db-seed refuses to run with APP_PROFILE=production (demo data)")
    asyncio.run(seed(database_url()))


if __name__ == "__main__":
    main()
