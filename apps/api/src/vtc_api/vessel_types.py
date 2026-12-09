"""Vessel type rules CRUD (DL-09): AIS ship type code ranges -> name, colour and map symbol.

Viewers read the rules (the map styles tracks by them); GIS admins edit them. Rule ranges never
overlap: the check and the write share one transaction (table lock on PostgreSQL; SQLite is
single-process). "Reset" restores the standard list. The worker reads the table for geofences that
target vessel types (DL-14), so writes publish `config.changed`; a rule a geofence targets cannot be
deleted or reset away (409).
"""

import re
import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, insert, select, text
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import publish
from vtc_api.db.models import VesselTypeRule
from vtc_api.db.vessel_type_defaults import default_rows
from vtc_api.geofences import refuse_if_used
from vtc_api.rbac import Permission, require

router = APIRouter(prefix="/vessel-types", tags=["vessel-types"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
GisAdmin = Annotated[CurrentUser, Depends(require(Permission.GIS_MANAGE))]
Symbol = Literal["ship", "barge", "rig", "tanker", "fso"]
Ranges = list[list[int]]
PART = re.compile(r"^(\d{1,2})\s*(?:-\s*(\d{1,2}))?$")


def normalise(value: Any) -> Ranges:
    """`"31-32, 52"` or `[[31, 32], [52, 52]]` -> sorted `[[31, 32], [52, 52]]`, overlaps merged."""
    if isinstance(value, str):
        pairs = []
        for part in value.split(","):
            m = PART.match(part.strip())
            if not m:
                raise ValueError(f"Bad code range {part.strip()!r}: use e.g. 31-32, 52")
            pairs.append([int(m[1]), int(m[2] or m[1])])
    elif isinstance(value, list) and all(isinstance(p, list) and len(p) == 2 for p in value):
        pairs = [list(p) for p in value]
    else:
        raise ValueError("ranges must be a text like '31-32, 52' or a list of [lo, hi]")
    if not pairs:
        raise ValueError("At least one code range is needed")
    if any(not all(isinstance(n, int) and 0 <= n <= 99 for n in p) or p[0] > p[1] for p in pairs):
        raise ValueError("Codes are 0-99 and a range runs low to high")
    merged: Ranges = []
    for lo, hi in sorted(pairs):
        if merged and lo <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    return merged


def show(ranges: Ranges) -> str:
    return ", ".join(str(lo) if lo == hi else f"{lo}-{hi}" for lo, hi in ranges)


class VesselTypeBody(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    ranges: Ranges | str
    colour: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    symbol: Symbol = "ship"

    @field_validator("ranges")
    @classmethod
    def _ranges(cls, v: Any) -> Ranges:
        return normalise(v)


class VesselTypeOut(BaseModel):
    id: uuid.UUID
    name: str
    ranges: Ranges
    colour: str
    symbol: Symbol


class VesselTypeList(BaseModel):
    items: list[VesselTypeOut]


def out(row: VesselTypeRule) -> dict[str, Any]:
    return VesselTypeOut.model_validate(row, from_attributes=True).model_dump(mode="json")


async def lock_and_check(db: Db, ranges: Ranges, own: uuid.UUID | None) -> None:
    """Lock the table (PostgreSQL), then refuse a range another rule already holds (409)."""
    if db.get_bind().dialect.name == "postgresql":
        await db.execute(text("LOCK TABLE vessel_type_rules IN SHARE ROW EXCLUSIVE MODE"))
    for other in await db.scalars(select(VesselTypeRule).where(VesselTypeRule.id != own)):
        for lo, hi in ranges:
            if any(lo <= o_hi and o_lo <= hi for o_lo, o_hi in other.ranges):
                raise HTTPException(
                    409, f"Codes {show(ranges)} overlap rule '{other.name}' ({show(other.ranges)})"
                )


async def commit(db: Db) -> None:
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, "Vessel type rule conflicts with an existing rule") from exc


async def get_rule(db: Db, rule_id: uuid.UUID) -> VesselTypeRule:
    row = await db.get(VesselTypeRule, rule_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Vessel type not found")
    return row


@router.get("")
async def list_vessel_types(db: Db, _: Viewer) -> VesselTypeList:
    rows = await db.scalars(
        select(VesselTypeRule).order_by(VesselTypeRule.position, VesselTypeRule.name)
    )
    return VesselTypeList(
        items=[VesselTypeOut.model_validate(r, from_attributes=True) for r in rows]
    )


@router.post("", status_code=201)
async def add_vessel_type(
    body: VesselTypeBody, request: Request, db: Db, _: GisAdmin
) -> VesselTypeOut:
    ranges: Ranges = body.ranges  # type: ignore[assignment]  # normalised by the validator
    await lock_and_check(db, ranges, None)
    last = await db.scalar(select(func.max(VesselTypeRule.position)))
    row = VesselTypeRule(**{**body.model_dump(), "position": 0 if last is None else last + 1})
    db.add(row)
    await db.flush()
    await audit(db, request, "vessel_type_created", "vessel_type", row.id, after=out(row))
    await commit(db)
    await publish(request, "vessel_type", row.id, "created")
    return VesselTypeOut.model_validate(row, from_attributes=True)


@router.post("/reset")
async def reset_vessel_types(request: Request, db: Db, _: GisAdmin) -> VesselTypeList:
    """Replace every rule with the standard list (custom rules and edits are lost)."""
    for rule_id in await db.scalars(select(VesselTypeRule.id)):
        await refuse_if_used(db, "by_type", rule_id, "vessel type")
    before = await db.scalar(select(func.count()).select_from(VesselTypeRule)) or 0
    await db.execute(delete(VesselTypeRule))
    rows = default_rows()
    await db.execute(insert(VesselTypeRule), rows)
    await audit(
        db,
        request,
        "vessel_types_reset",
        "vessel_type",
        before={"count": before},
        after={"count": len(rows)},
    )
    await commit(db)
    await publish(request, "vessel_type", uuid.uuid4(), "updated")
    return await list_vessel_types(db, _)


@router.put("/{rule_id}")
async def update_vessel_type(
    rule_id: uuid.UUID, body: VesselTypeBody, request: Request, db: Db, _: GisAdmin
) -> VesselTypeOut:
    row = await get_rule(db, rule_id)
    before = out(row)
    ranges: Ranges = body.ranges  # type: ignore[assignment]
    await lock_and_check(db, ranges, rule_id)
    for field, value in body.model_dump().items():
        setattr(row, field, value)
    await audit(
        db, request, "vessel_type_updated", "vessel_type", rule_id, before=before, after=out(row)
    )
    await commit(db)
    await publish(request, "vessel_type", rule_id, "updated")
    return VesselTypeOut.model_validate(row, from_attributes=True)


@router.delete("/{rule_id}", status_code=204)
async def delete_vessel_type(rule_id: uuid.UUID, request: Request, db: Db, _: GisAdmin) -> None:
    row = await get_rule(db, rule_id)
    await refuse_if_used(db, "by_type", rule_id, "vessel type")
    before = out(row)
    await db.delete(row)
    await audit(db, request, "vessel_type_deleted", "vessel_type", rule_id, before=before)
    await commit(db)
    await publish(request, "vessel_type", rule_id, "deleted")
