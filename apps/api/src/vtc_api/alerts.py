"""Geofence alerts (SPEC §6.2, FR-5, T-208): list, acknowledge, resolve.

The worker (vtc_worker.geofencing) opens alerts and publishes each new one as AlertOut JSON on
the Redis channel `alerts.new` (SPEC §5.4); the WebSocket gateway forwards it to sockets whose
user holds ALERTS_VIEW as `{"type": "alert.new", "alert": AlertOut}` (SPEC §6.2 event name).
Ack/resolve publish the changed AlertOut on `alerts.updated` after the commit; the gateway forwards
it the same way as `{"type": "alert.updated", "alert": AlertOut}`, so other screens update live.
Lifecycle: open -> acknowledged -> resolved, or open -> resolved. Repeating the transition an
alert already made returns it unchanged (no event); any other move is 409. Changes are audited in
the same transaction.
"""

import uuid
from datetime import UTC, datetime
from typing import Annotated, Any, Literal

import structlog
from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, FiniteFloat
from redis.exceptions import RedisError
from sqlalchemy import func, select
from starlette.exceptions import HTTPException
from vtc_domain.models import AlertSeverity, GeofenceRuleType

from vtc_api.audit import audit
from vtc_api.auth import CurrentUser, Db
from vtc_api.crud import Limit, Offset, Page, lat_lon, paged
from vtc_api.db.models import Alert, Geofence
from vtc_api.rbac import Permission, require

log = structlog.get_logger("vtc_api.alerts")
router = APIRouter(prefix="/alerts", tags=["alerts"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.ALERTS_VIEW))]
Handler = Annotated[CurrentUser, Depends(require(Permission.ALERTS_HANDLE))]
CHANNEL = "alerts.new"
UPDATED_CHANNEL = "alerts.updated"
Status = Literal["open", "acknowledged", "resolved"]


class AlertOut(BaseModel):
    id: uuid.UUID
    geofence_id: uuid.UUID | None
    geofence_name: str | None
    asset_id: uuid.UUID | None
    track_id: str | None
    rule_type: GeofenceRuleType
    severity: AlertSeverity
    reason: str
    lat: FiniteFloat
    lon: FiniteFloat
    opened_at: datetime
    status: Status
    ack_by: uuid.UUID | None = None
    ack_at: datetime | None = None
    resolved_by: uuid.UUID | None = None
    resolved_at: datetime | None = None


def query() -> Any:
    return select(Alert, Geofence.name, func.ST_AsGeoJSON(Alert.geom)).outerjoin(
        Geofence, Geofence.id == Alert.geofence_id
    )


def out(row: Alert, geofence_name: str | None, geojson: str) -> AlertOut:
    lat, lon = lat_lon(geojson)
    fields = {f: getattr(row, f) for f in AlertOut.model_fields if hasattr(Alert, f)}
    return AlertOut.model_validate(
        {**fields, "geofence_name": geofence_name, "lat": lat, "lon": lon}
    )


async def fetch(db: Db, alert_id: uuid.UUID) -> AlertOut:
    row = (await db.execute(query().where(Alert.id == alert_id))).one_or_none()
    if row is None:
        raise HTTPException(404, "Alert not found")
    return out(*row)


@router.get("")
async def list_alerts(
    db: Db,
    _: Viewer,
    status: Status | None = None,
    geofence_id: uuid.UUID | None = None,
    opened_from: Annotated[datetime | None, Query(alias="from")] = None,
    opened_to: Annotated[datetime | None, Query(alias="to")] = None,
    limit: Limit = 100,
    offset: Offset = 0,
) -> Page[AlertOut]:
    """Newest first. `from` / `to` bound opened_at (inclusive / exclusive)."""
    stmt = query().order_by(Alert.opened_at.desc(), Alert.id)
    if status:
        stmt = stmt.where(Alert.status == status)
    if geofence_id:
        stmt = stmt.where(Alert.geofence_id == geofence_id)
    if opened_from:
        stmt = stmt.where(Alert.opened_at >= opened_from)
    if opened_to:
        stmt = stmt.where(Alert.opened_at < opened_to)
    total, rows = await paged(db, stmt, limit, offset)
    return Page(items=[out(*r) for r in rows], total=total, limit=limit, offset=offset)


async def transition(
    alert_id: uuid.UUID, target: Status, request: Request, db: Db, user: CurrentUser
) -> AlertOut:
    row = await db.get(Alert, alert_id, with_for_update=True)
    if row is None:
        raise HTTPException(404, "Alert not found")
    if row.status != target:
        allowed = {"acknowledged": ("open",), "resolved": ("open", "acknowledged")}[target]
        if row.status not in allowed:
            raise HTTPException(409, f"Alert is {row.status}: cannot become {target}")
        before = {"status": row.status}
        now = datetime.now(UTC)
        if target == "acknowledged":
            row.ack_by, row.ack_at = user.id, now
        else:
            row.resolved_by, row.resolved_at = user.id, now
        row.status = target
        await db.flush()
        await audit(
            db, request, f"alert_{target}", "alert", alert_id, before=before,
            after={"status": target},
        )  # fmt: skip
        await db.commit()
        alert = await fetch(db, alert_id)
        try:
            await request.app.state.redis.publish(UPDATED_CHANNEL, alert.model_dump_json())
        except RedisError:  # committed: other screens catch up on their next GET /alerts
            log.warning("alert_updated_publish_failed", alert_id=str(alert_id), exc_info=True)
        return alert
    return await fetch(db, alert_id)


@router.post("/{alert_id}/ack")
async def acknowledge(alert_id: uuid.UUID, request: Request, db: Db, user: Handler) -> AlertOut:
    return await transition(alert_id, "acknowledged", request, db, user)


@router.post("/{alert_id}/resolve")
async def resolve(alert_id: uuid.UUID, request: Request, db: Db, user: Handler) -> AlertOut:
    return await transition(alert_id, "resolved", request, db, user)
