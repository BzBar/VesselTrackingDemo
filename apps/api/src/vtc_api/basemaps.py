"""Basemaps CRUD (SPEC §5.6, §5.7, §6.2; T-109): ArcGIS MapServer or XYZ tile template.

The browser loads these URLs, so: https, or http only to an INTERNAL_ALLOWLIST host:port.
One default per theme (DB index uq_basemaps_default_theme): setting a new default clears the
old one in the same transaction; a concurrent race loses with 409. theme=None ("any") is its own
bucket and the fallback: the web app picks the current theme's default, else the "any" default,
else the first by label (features/gis/basemaps.ts resolveBasemap), so one wins per theme.
"""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Action, Limit, Offset, Page, https_or_internal, paged, publish
from vtc_api.db.models import Basemap
from vtc_api.rbac import Permission, require

router = APIRouter(prefix="/basemaps", tags=["basemaps"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
GisAdmin = Annotated[CurrentUser, Depends(require(Permission.GIS_MANAGE))]


class BasemapIn(BaseModel):
    label: str = Field(min_length=1, max_length=200)
    kind: Literal["arcgis_mapserver", "xyz"]
    url: str = Field(min_length=1, max_length=2048)
    attribution: str = Field(default="", max_length=500)
    is_default: bool = False
    theme: Literal["light", "dark"] | None = None  # None = any theme


class BasemapOut(BasemapIn):
    id: uuid.UUID


def check(body: BasemapIn, request: Request) -> None:
    url = https_or_internal(body.url, "url", request.app.state.egress)
    if body.kind == "xyz" and not all(p in body.url for p in ("{z}", "{x}", "{y}")):
        raise HTTPException(422, "url: an XYZ template needs {z}, {x} and {y}")
    if body.kind == "arcgis_mapserver" and not url.path.rstrip("/").lower().endswith("/mapserver"):
        raise HTTPException(422, "url: must be an ArcGIS .../MapServer URL")


def out(row: Basemap) -> BasemapOut:
    return BasemapOut.model_validate(row, from_attributes=True)


async def save(db: Db, request: Request, row: Basemap, body: BasemapIn) -> list[uuid.UUID]:
    """Apply the body; a new default demotes the theme's old one (audited, announced)."""
    check(body, request)
    demoted: list[uuid.UUID] = []
    if body.is_default:
        demoted = list(
            await db.scalars(
                update(Basemap)
                .where(
                    Basemap.is_default,
                    Basemap.theme.is_not_distinct_from(body.theme),
                    Basemap.id.is_distinct_from(row.id),
                )
                .values(is_default=False)
                .returning(Basemap.id)
            )
        )
    for field, value in body.model_dump().items():
        setattr(row, field, value)
    db.add(row)
    try:
        await db.flush()
    except IntegrityError:
        raise HTTPException(409, "Another default basemap was set for this theme; retry") from None
    for other in demoted:
        await audit(
            db,
            request,
            "basemap_updated",
            "basemap",
            other,
            before={"is_default": True},
            after={"is_default": False},
        )
    return demoted


async def get_row(db: Db, basemap_id: uuid.UUID) -> Basemap:
    row = await db.get(Basemap, basemap_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Basemap not found")
    return row


async def announce(
    request: Request, basemap_id: uuid.UUID, action: Action, demoted: list[uuid.UUID]
) -> None:
    await publish(request, "basemap", basemap_id, action)
    for other in demoted:
        await publish(request, "basemap", other, "updated")


def snapshot(b: BasemapOut) -> dict[str, Any]:
    return b.model_dump(mode="json")


@router.get("")
async def list_basemaps(
    db: Db, _: Viewer, limit: Limit = 100, offset: Offset = 0
) -> Page[BasemapOut]:
    stmt = select(Basemap).order_by(Basemap.label, Basemap.id)
    total, rows = await paged(db, stmt, limit, offset)
    return Page(items=[out(r[0]) for r in rows], total=total, limit=limit, offset=offset)


@router.get("/{basemap_id}")
async def get_basemap(basemap_id: uuid.UUID, db: Db, _: Viewer) -> BasemapOut:
    row = await db.get(Basemap, basemap_id)
    if row is None:
        raise HTTPException(404, "Basemap not found")
    return out(row)


@router.post("", status_code=201)
async def create_basemap(body: BasemapIn, request: Request, db: Db, _: GisAdmin) -> BasemapOut:
    row = Basemap()
    demoted = await save(db, request, row, body)
    result = out(row)
    await audit(db, request, "basemap_created", "basemap", row.id, after=snapshot(result))
    await db.commit()
    await announce(request, row.id, "created", demoted)
    return result


@router.put("/{basemap_id}")
async def update_basemap(
    basemap_id: uuid.UUID, body: BasemapIn, request: Request, db: Db, _: GisAdmin
) -> BasemapOut:
    row = await get_row(db, basemap_id)
    before = snapshot(out(row))
    demoted = await save(db, request, row, body)
    result = out(row)
    await audit(
        db, request, "basemap_updated", "basemap", basemap_id, before=before, after=snapshot(result)
    )
    await db.commit()
    await announce(request, basemap_id, "updated", demoted)
    return result


@router.delete("/{basemap_id}", status_code=204)
async def delete_basemap(basemap_id: uuid.UUID, request: Request, db: Db, _: GisAdmin) -> None:
    before = snapshot(out(await get_row(db, basemap_id)))
    await db.execute(delete(Basemap).where(Basemap.id == basemap_id))
    await audit(db, request, "basemap_deleted", "basemap", basemap_id, before=before)
    await db.commit()
    await publish(request, "basemap", basemap_id, "deleted")
