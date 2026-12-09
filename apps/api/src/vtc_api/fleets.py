"""Fleets CRUD (DL-12): a name plus a list of MMSIs (AIS_ID). The map and the asset list show only
the vessels of the fleets a user picks; a vessel may be in several. Viewers read, GIS admins edit.
The worker reads the table for geofences that target fleets (DL-14), so writes publish
`config.changed`; a fleet a geofence targets cannot be deleted (409).
"""

import re
import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import publish
from vtc_api.db.models import Fleet
from vtc_api.geofences import refuse_if_used
from vtc_api.rbac import Permission, require

router = APIRouter(prefix="/fleets", tags=["fleets"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
GisAdmin = Annotated[CurrentUser, Depends(require(Permission.GIS_MANAGE))]
MAX_MMSIS = 2000
MMSI = re.compile(r"\d{9}")


def parse_mmsis(value: Any) -> list[str]:
    """`"123456789, 987654321\\n..."` or a list of strings -> unique 9-digit MMSIs, in order."""
    if isinstance(value, str):
        parts = re.split(r"[\s,;]+", value.strip())
    elif isinstance(value, list) and all(isinstance(p, str) for p in value):
        parts = [p.strip() for p in value]
    else:
        raise ValueError("mmsis must be a text list or a list of strings")
    found = list(dict.fromkeys(p for p in parts if p))
    if bad := [p for p in found if not MMSI.fullmatch(p)]:
        raise ValueError(f"Not a 9-digit MMSI: {bad[0][:20]!r}")
    if len(found) > MAX_MMSIS:
        raise ValueError(f"At most {MAX_MMSIS} MMSIs per fleet")
    return found


class FleetBody(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    mmsis: list[str] | str = Field(default_factory=list)

    @field_validator("mmsis")
    @classmethod
    def _mmsis(cls, v: Any) -> list[str]:
        return parse_mmsis(v)


class FleetOut(BaseModel):
    id: uuid.UUID
    name: str
    mmsis: list[str]


class FleetList(BaseModel):
    items: list[FleetOut]


def out(row: Fleet) -> FleetOut:
    return FleetOut.model_validate(row, from_attributes=True)


async def commit(db: Db) -> None:
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "A fleet with this name already exists") from exc


async def get_fleet(db: Db, fleet_id: uuid.UUID) -> Fleet:
    row = await db.get(Fleet, fleet_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Fleet not found")
    return row


async def check_name(db: Db, name: str, own: uuid.UUID | None) -> None:
    if await db.scalar(select(Fleet.id).where(Fleet.name == name, Fleet.id != own)):
        raise HTTPException(409, "A fleet with this name already exists")


@router.get("")
async def list_fleets(db: Db, _: Viewer) -> FleetList:
    rows = await db.scalars(select(Fleet).order_by(Fleet.position, Fleet.name))
    return FleetList(items=[out(r) for r in rows])


@router.post("", status_code=201)
async def add_fleet(body: FleetBody, request: Request, db: Db, _: GisAdmin) -> FleetOut:
    await check_name(db, body.name, None)
    last = await db.scalar(select(func.max(Fleet.position)))
    row = Fleet(
        name=body.name, mmsis=parse_mmsis(body.mmsis), position=0 if last is None else last + 1
    )
    db.add(row)
    await db.flush()
    await audit(
        db, request, "fleet_created", "fleet", row.id, after=out(row).model_dump(mode="json")
    )
    await commit(db)
    await publish(request, "fleet", row.id, "created")
    return out(row)


@router.put("/{fleet_id}")
async def update_fleet(
    fleet_id: uuid.UUID, body: FleetBody, request: Request, db: Db, _: GisAdmin
) -> FleetOut:
    row = await get_fleet(db, fleet_id)
    before = out(row).model_dump(mode="json")
    await check_name(db, body.name, fleet_id)
    row.name = body.name
    row.mmsis = parse_mmsis(body.mmsis)  # already clean: narrows the type
    await audit(
        db, request, "fleet_updated", "fleet", fleet_id, before=before,
        after=out(row).model_dump(mode="json"),
    )  # fmt: skip
    await commit(db)
    await publish(request, "fleet", fleet_id, "updated")
    return out(row)


@router.delete("/{fleet_id}", status_code=204)
async def delete_fleet(fleet_id: uuid.UUID, request: Request, db: Db, _: GisAdmin) -> None:
    row = await get_fleet(db, fleet_id)
    await refuse_if_used(db, "by_group", fleet_id, "fleet")
    before = out(row).model_dump(mode="json")
    await db.delete(row)
    await audit(db, request, "fleet_deleted", "fleet", fleet_id, before=before)
    await commit(db)
    await publish(request, "fleet", fleet_id, "deleted")
