"""Geofence rules CRUD and shapefile import (SPEC §5.7, §6.2, §6.4; T-109, gap G8).

JSON is the web/domain `GeofenceZone` shape (camelCase, [lat, lon]); storage is PostGIS:
circle = Point + radius_nm, polygon = Polygon (ring 0 outer, the rest holes).
Concurrency: last write wins (no version column).
"""

import asyncio
import json
import re
import uuid
from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import Annotated, Any, Literal

import shapely
import structlog
from fastapi import APIRouter, Depends, File, Form, Request, UploadFile
from pydantic import Field, ValidationError, field_validator
from sqlalchemy import delete, func, select, text
from starlette.exceptions import HTTPException
from vtc_domain.models import (
    AlertSeverity,
    CamelModel,
    CircleGeometry,
    GeofenceGeometry,
    GeofenceRuleType,
    GeofenceStyle,
    GeofenceTargetMode,
    GeofenceZone,
    PolygonGeometry,
)

from vtc_api import shapefiles
from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Limit, Offset, Page, paged, publish
from vtc_api.db.models import Fleet, Geofence, VesselTypeRule
from vtc_api.rbac import Permission, require

router = APIRouter(prefix="/geofences", tags=["geofences"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
Manager = Annotated[CurrentUser, Depends(require(Permission.GEOFENCES_MANAGE))]
log = structlog.get_logger("vtc_api.geofences")

MAX_VERTICES = shapefiles.MAX_VERTICES  # per geofence, all rings
MAX_RADIUS_NM = 1000.0
HEX_COLOR = r"^#[0-9A-Fa-f]{6}$"
DEFAULT_SHAPEFILE_COLOR = "#06B6D4"  # web LAYER_COLORS[0]
Name = Annotated[str, Field(min_length=1, max_length=200)]


def in_wgs84(lat: float, lon: float) -> bool:
    return -90 <= lat <= 90 and -180 <= lon <= 180  # False for NaN


class GeofenceIn(CamelModel):
    name: Name
    description: str = Field(default="", max_length=2000)
    geometry: GeofenceGeometry
    source: Literal["preset", "drawn", "shapefile"] = "drawn"
    rule_type: GeofenceRuleType
    target_mode: GeofenceTargetMode = "all"
    target_values: list[Annotated[str, Field(max_length=200)]] = Field(
        default_factory=list, max_length=1000
    )
    max_speed_kts: float | None = Field(default=None, gt=0, le=1000)
    max_loiter_minutes: float | None = Field(default=None, gt=0, le=525_600)
    severity: AlertSeverity
    enabled: bool = True
    color: str = Field(pattern=HEX_COLOR)
    # Optional so clients from before DL-17 keep working (an omitted style resets to the default).
    style: GeofenceStyle = Field(default_factory=GeofenceStyle)

    @field_validator("geometry")
    @classmethod
    def valid_geometry(
        cls, g: PolygonGeometry | CircleGeometry
    ) -> PolygonGeometry | CircleGeometry:
        if isinstance(g, CircleGeometry):
            if not in_wgs84(*g.center):
                raise ValueError("center must be [lat, lon] in WGS84 degrees")
            if not 0 < g.radius_nm <= MAX_RADIUS_NM:
                raise ValueError(f"radiusNm must be > 0 and <= {MAX_RADIUS_NM:g}")
            return g
        if not g.rings:
            raise ValueError("polygon needs an outer ring")
        if sum(len(r) for r in g.rings) > MAX_VERTICES:
            raise ValueError(f"polygon has more than {MAX_VERTICES} vertices")
        for ring in g.rings:
            if len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError("each ring must be closed (first = last) with >= 4 points")
            if not all(in_wgs84(lat, lon) for lat, lon in ring):
                raise ValueError("coordinates must be [lat, lon] in WGS84 degrees")
        return g


def ewkt(g: PolygonGeometry | CircleGeometry) -> str:
    if isinstance(g, CircleGeometry):
        return f"SRID=4326;POINT({g.center[1]} {g.center[0]})"
    rings = ",".join("(" + ",".join(f"{lon} {lat}" for lat, lon in r) + ")" for r in g.rings)
    return f"SRID=4326;POLYGON({rings})"


def out(row: Geofence, geojson: str) -> GeofenceZone:
    coords = json.loads(geojson)["coordinates"]
    geometry: PolygonGeometry | CircleGeometry
    if row.radius_nm is None:
        rings = [[(p[1], p[0]) for p in ring] for ring in coords]
        geometry = PolygonGeometry(kind="polygon", rings=rings)
    else:
        center = (coords[1], coords[0])
        geometry = CircleGeometry(kind="circle", center=center, radius_nm=row.radius_nm)
    fields = {f: getattr(row, f) for f in GeofenceIn.model_fields if f != "geometry"}
    return GeofenceZone.model_validate({**fields, "id": str(row.id), "geometry": geometry})


def with_geojson() -> Any:
    return select(Geofence, func.ST_AsGeoJSON(Geofence.geom, 9))


async def fetch(db: Db, geofence_id: uuid.UUID) -> GeofenceZone:
    row = (await db.execute(with_geojson().where(Geofence.id == geofence_id))).one_or_none()
    if row is None:
        raise HTTPException(404, "Geofence not found")
    return out(row[0], row[1])


def snapshot(zone: GeofenceZone) -> dict[str, Any]:
    return zone.model_dump(mode="json")


async def check_targets(db: Db, body: GeofenceIn) -> None:
    """DL-14: by_group values are fleet ids, by_type vessel type rule ids, by_asset_list MMSIs."""
    values = body.target_values
    if body.target_mode == "all":
        return
    if not values:
        raise HTTPException(422, "targetValues: pick at least one target")
    if body.target_mode == "by_asset_list":
        if bad := [v for v in values if not re.fullmatch(r"\d{9}", v)]:
            raise HTTPException(422, f"targetValues: not a 9-digit MMSI: {bad[0][:20]!r}")
        return
    model = Fleet if body.target_mode == "by_group" else VesselTypeRule
    what = "fleet" if model is Fleet else "vessel type"
    try:
        ids = list(dict.fromkeys(uuid.UUID(v) for v in values))
    except ValueError:
        raise HTTPException(422, f"targetValues: unknown {what} id") from None
    known = set(await db.scalars(select(model.id).where(model.id.in_(ids))))
    if len(known) != len(ids):
        raise HTTPException(422, f"targetValues: unknown {what} id")
    # Stored canonical (lowercase, hyphenated, deduped): the worker and the in-use check
    # compare strings, so "ABC…" or an unhyphenated id must not slip through as a dead target.
    body.target_values = [str(i) for i in ids]


async def used_by(db: Db, mode: str, target_id: uuid.UUID) -> list[str]:
    """Names of the geofences targeting this fleet / vessel type rule id."""
    rows = await db.execute(
        select(Geofence.name, Geofence.target_values)
        .where(Geofence.target_mode == mode)
        .order_by(Geofence.name)
    )
    return [name for name, values in rows if str(target_id) in values]


async def refuse_if_used(db: Db, mode: str, target_id: uuid.UUID, what: str) -> None:
    if names := await used_by(db, mode, target_id):
        raise HTTPException(409, f"This {what} is used by geofences: {', '.join(names)}")


async def apply(db: Db, row: Geofence, body: GeofenceIn, label: str = "geometry") -> None:
    """Copy the body onto the row; PostGIS rejects self-intersecting polygons (422)."""
    await check_targets(db, body)
    geom = ewkt(body.geometry)
    if isinstance(body.geometry, PolygonGeometry):
        if db.get_bind().dialect.name == "sqlite":  # profile local: GEOS directly, same wording
            reason = shapely.is_valid_reason(shapely.from_wkt(geom.split(";", 1)[1]))
        else:
            reason = await db.scalar(
                text("SELECT ST_IsValidReason(ST_GeomFromEWKT(:g))"), {"g": geom}
            )
        if reason != "Valid Geometry":
            raise HTTPException(422, f"{label}: invalid polygon ({reason})")
    for field in GeofenceIn.model_fields:
        if field != "geometry":
            value = getattr(body, field)
            setattr(row, field, value.model_dump(by_alias=True) if field == "style" else value)
    row.geom = geom
    row.radius_nm = body.geometry.radius_nm if isinstance(body.geometry, CircleGeometry) else None
    row.updated_at = datetime.now(UTC)
    db.add(row)
    await db.flush()


@router.get("")
async def list_geofences(
    db: Db, _: Viewer, limit: Limit = 100, offset: Offset = 0
) -> Page[GeofenceZone]:
    total, rows = await paged(
        db, with_geojson().order_by(Geofence.name, Geofence.id), limit, offset
    )
    return Page(items=[out(r[0], r[1]) for r in rows], total=total, limit=limit, offset=offset)


@router.get("/{geofence_id}")
async def get_geofence(geofence_id: uuid.UUID, db: Db, _: Viewer) -> GeofenceZone:
    return await fetch(db, geofence_id)


async def create(
    db: Db, request: Request, body: GeofenceIn, user: CurrentUser, label: str = "geometry"
) -> GeofenceZone:
    row = Geofence(created_by=user.id)
    await apply(db, row, body, label)
    result = await fetch(db, row.id)
    await audit(db, request, "geofence_created", "geofence", row.id, after=snapshot(result))
    return result


@router.post("", status_code=201)
async def create_geofence(
    body: GeofenceIn, request: Request, db: Db, user: Manager
) -> GeofenceZone:
    result = await create(db, request, body, user)
    await db.commit()
    await publish(request, "geofence", uuid.UUID(result.id), "created")
    return result


@router.put("/{geofence_id}")
async def update_geofence(
    geofence_id: uuid.UUID, body: GeofenceIn, request: Request, db: Db, _: Manager
) -> GeofenceZone:
    row = await db.get(Geofence, geofence_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Geofence not found")
    before = snapshot(await fetch(db, geofence_id))
    await apply(db, row, body)
    result = await fetch(db, geofence_id)
    await audit(
        db,
        request,
        "geofence_updated",
        "geofence",
        geofence_id,
        before=before,
        after=snapshot(result),
    )
    await db.commit()
    await publish(request, "geofence", geofence_id, "updated")
    return result


@router.delete("/{geofence_id}", status_code=204)
async def delete_geofence(geofence_id: uuid.UUID, request: Request, db: Db, _: Manager) -> None:
    before = snapshot(await fetch(db, geofence_id))
    await db.execute(delete(Geofence).where(Geofence.id == geofence_id))
    await audit(db, request, "geofence_deleted", "geofence", geofence_id, before=before)
    await db.commit()
    await publish(request, "geofence", geofence_id, "deleted")


@router.post("/import/shapefile", status_code=201)
async def import_shapefile(
    file: Annotated[UploadFile, File(description="Zipped .shp (+ .shx/.dbf/.prj)")],
    request: Request,
    db: Db,
    user: Manager,
    color: Annotated[str, Form(pattern=HEX_COLOR)] = DEFAULT_SHAPEFILE_COLOR,
) -> list[GeofenceZone]:
    """One geofence per polygon (web parser rules). All or nothing. Size capped by the 2 MB
    request limit (HardeningMiddleware, proxy)."""
    layer = PurePosixPath((file.filename or "").replace("\\", "/")).name
    layer = (layer[:-4] if layer.lower().endswith(".zip") else layer)[:100] or "Imported Shapefile"
    try:
        # CPU-bound parse/reprojection off the event loop.
        zones = await asyncio.to_thread(shapefiles.read_zones, await file.read(), layer, color)
    except shapefiles.ShapefileError as exc:
        log.info("shapefile_rejected", reason=str(exc), cause=repr(exc.__cause__))
        raise HTTPException(422, f"file: {exc}") from None
    created = []
    for n, raw in enumerate(zones, 1):
        try:
            body = GeofenceIn.model_validate(raw)
        except ValidationError as exc:
            msg = "; ".join(e["msg"] for e in exc.errors(include_input=False))
            raise HTTPException(422, f"file: polygon {n}: {msg}") from None
        created.append(await create(db, request, body, user, label=f"file: polygon {n}"))
    await db.commit()
    for zone in created:
        await publish(request, "geofence", uuid.UUID(zone.id), "created")
    return created
