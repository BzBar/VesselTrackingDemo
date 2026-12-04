"""Audit log viewer and CSV export for System Admins (T-105, SPEC §5.7 "audit:view")."""

import csv
import io
import json
import uuid
from collections.abc import AsyncIterator
from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import Select, select

from vtc_api.auth import CurrentUser, Db
from vtc_api.db.models import AuditLog
from vtc_api.rbac import Permission, require

PAGE_MAX = 200
EXPORT_MAX_ROWS = 50_000
CSV_FORMULA_PREFIXES = ("=", "+", "-", "@", "\uff1d", "\uff0b", "\uff0d", "\uff20")  # + fullwidth

router = APIRouter(prefix="/audit", tags=["audit"])
Auditor = Annotated[CurrentUser, Depends(require(Permission.AUDIT_VIEW))]


class AuditQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    user_id: uuid.UUID | None = None
    action: str | None = Field(default=None, max_length=200)
    entity: str | None = Field(default=None, max_length=200)
    since: AwareDatetime | None = Field(default=None, alias="from")
    until: AwareDatetime | None = Field(default=None, alias="to")


class AuditPageQuery(AuditQuery):
    limit: int = Field(default=50, ge=1, le=PAGE_MAX)
    before_id: int | None = Field(default=None, ge=1)  # keyset: rows older than this id


class AuditOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    ts: datetime
    user_id: uuid.UUID | None
    action: str
    entity: str
    entity_id: str | None
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    ip: str | None
    request_id: str | None
    user_agent: str | None


class AuditPage(BaseModel):
    items: list[AuditOut]
    next_before_id: int | None


COLUMNS = list(AuditOut.model_fields)


def filtered(q: AuditQuery) -> Select[AuditLog]:
    stmt = select(AuditLog).order_by(AuditLog.id.desc())
    if q.user_id is not None:
        stmt = stmt.where(AuditLog.user_id == q.user_id)
    if q.action is not None:
        stmt = stmt.where(AuditLog.action == q.action)
    if q.entity is not None:
        stmt = stmt.where(AuditLog.entity == q.entity)
    if q.since is not None:
        stmt = stmt.where(AuditLog.ts >= q.since)
    if q.until is not None:
        stmt = stmt.where(AuditLog.ts < q.until)
    return stmt


def row_out(row: AuditLog) -> AuditOut:
    values = {c: getattr(row, c) for c in COLUMNS}
    return AuditOut.model_validate(values | {"ip": None if row.ip is None else str(row.ip)})


@router.get("")
async def list_audit(db: Db, _: Auditor, q: Annotated[AuditPageQuery, Query()]) -> AuditPage:
    stmt = filtered(q)
    if q.before_id is not None:
        stmt = stmt.where(AuditLog.id < q.before_id)
    rows = list(await db.scalars(stmt.limit(q.limit + 1)))
    more = len(rows) > q.limit
    items = [row_out(r) for r in rows[: q.limit]]
    return AuditPage(items=items, next_before_id=items[-1].id if more else None)


def csv_cell(value: object) -> str:
    """CSV-injection safe: spreadsheets run cells starting with = + - @ (also after leading
    whitespace, and fullwidth forms) as formulas; a leading tab or CR is escaped too."""
    if value is None:
        text = ""
    elif isinstance(value, dict | list):
        text = json.dumps(value)
    else:
        text = str(value)
    risky = text.startswith(("\t", "\r")) or text.lstrip().startswith(CSV_FORMULA_PREFIXES)
    return "'" + text if risky else text


def csv_line(cells: list[object]) -> str:
    buf = io.StringIO()
    # Quote every cell: a ";" list separator (some Excel locales) cannot split one into a formula.
    csv.writer(buf, quoting=csv.QUOTE_ALL).writerow([csv_cell(c) for c in cells])
    return buf.getvalue()


@router.get("/export.csv")
async def export_audit(db: Db, _: Auditor, q: Annotated[AuditQuery, Query()]) -> StreamingResponse:
    """Newest first, at most EXPORT_MAX_ROWS rows (narrow the filters for older ones)."""

    async def lines() -> AsyncIterator[str]:
        yield csv_line(list(COLUMNS))
        result = await db.stream_scalars(filtered(q).limit(EXPORT_MAX_ROWS))
        async for row in result:
            out = row_out(row)
            yield csv_line([getattr(out, c) for c in COLUMNS])

    headers = {
        "Content-Disposition": 'attachment; filename="audit.csv"',
        "Cache-Control": "no-store",
    }
    return StreamingResponse(lines(), media_type="text/csv; charset=utf-8", headers=headers)
