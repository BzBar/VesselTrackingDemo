"""Dev seed (`make db-seed`): facilities, the 4 demo geofences, sector bookmarks (shared) and
dev basemaps. No users, no fleet. Idempotent: fixed ids, conflicts are skipped.

Data comes from packages/fixtures/dev_seed.json (`make fixtures`, from thailandFleetSeed.ts).
"""

import asyncio
import json
import os
import uuid
from pathlib import Path
from typing import Any

from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import create_async_engine
from vtc_domain.models import CircleGeometry, GeofenceZone, LatLon

from vtc_api.db import database_url
from vtc_api.db.models import Base, Basemap, Bookmark, Facility, Geofence

# shortcut: repo-relative path, works from a source checkout only (dev seed is never run in images).
FIXTURE = Path(__file__).resolve().parents[5] / "packages/fixtures/dev_seed.json"
NAMESPACE = uuid.UUID("5f0c8a52-6d0e-4a54-9a1e-7c1d2b3e4f50")
BASEMAPS = [  # dev only (SPEC §5.6); production uses the internal ArcGIS MapServer
    {
        "id": "osm_standard",
        "label": "OpenStreetMap",
        "kind": "xyz",
        "url": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        "attribution": "&copy; OpenStreetMap contributors",
        "is_default": True,
        "theme": "light",
    },
    {
        "id": "carto_dark",
        "label": "CARTO Dark",
        "kind": "xyz",
        "url": "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
        "attribution": "&copy; OpenStreetMap &copy; CARTO",
        "is_default": False,
        "theme": "dark",
    },
    {
        "id": "esri_ocean",
        "label": "Esri Ocean",
        "kind": "arcgis_mapserver",
        "url": "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer",
        "attribution": "&copy; Esri, GEBCO, NOAA",
        "is_default": False,
        "theme": "light",
    },
]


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
    fields = zone.model_dump(exclude={"id", "geometry"})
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
        Basemap: [{**b, "id": seed_id(str(b["id"]))} for b in BASEMAPS],
    }


async def seed(url: str) -> None:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            for model, values in rows(data).items():
                await conn.execute(insert(model).values(values).on_conflict_do_nothing())
    finally:
        await engine.dispose()


def main() -> None:
    if os.environ.get("APP_PROFILE") == "production":
        raise SystemExit("db-seed refuses to run with APP_PROFILE=production (demo data)")
    asyncio.run(seed(database_url()))


if __name__ == "__main__":
    main()
