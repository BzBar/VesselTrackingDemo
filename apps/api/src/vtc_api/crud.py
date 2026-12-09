"""Shared bits of the configuration CRUD routers (T-109): paging, URL rules, `config.changed`.

Every mutation audits in its own transaction, commits, then publishes
`{"entity", "id", "action"}` on the Redis channel `config.changed` so the worker (T-208) reloads.
Pub/sub is fire-and-forget: a lost message is not retried, so the worker must also reload on
start and periodically.
"""

import json
import uuid
from collections.abc import Sequence
from typing import Annotated, Any, Literal
from urllib.parse import SplitResult, urlsplit

import structlog
from fastapi import Query, Request
from pydantic import BaseModel
from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException

from vtc_api.net.safe_fetch import DEFAULT_PORTS, EgressSettings, _host_port, _norm_host

CHANNEL = "config.changed"
log = structlog.get_logger("vtc_api.config")
Limit = Annotated[int, Query(ge=1, le=200)]
Offset = Annotated[int, Query(ge=0)]
Action = Literal["created", "updated", "deleted"]


class Page[T](BaseModel):
    items: list[T]
    total: int
    limit: int
    offset: int


async def paged(
    db: AsyncSession, stmt: Select[Any], limit: int, offset: int
) -> tuple[int, Sequence[Any]]:
    total = await db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
    rows = (await db.execute(stmt.limit(limit).offset(offset))).all()
    return total or 0, rows


async def publish(request: Request, entity: str, entity_id: uuid.UUID, action: Action) -> None:
    """After commit only: a rolled-back change is never announced. Never fails the request."""
    message = json.dumps({"entity": entity, "id": str(entity_id), "action": action})
    try:
        await request.app.state.redis.publish(CHANNEL, message)
    except Exception:
        log.warning("config_publish_failed", entity=entity, id=str(entity_id), exc_info=True)


def lat_lon(geojson: str) -> tuple[float, float]:
    """ST_AsGeoJSON of a point as the web app's [lat, lon]."""
    lon, lat = json.loads(geojson)["coordinates"][:2]
    return lat, lon


def checked_url(raw: str, field: str) -> SplitResult:
    """safe_fetch's URL rules: http(s), a host, no userinfo, a valid port, no whitespace."""
    bad = HTTPException(422, f"{field}: must be an http(s) URL with a host and no credentials")
    if any(c.isspace() or not c.isprintable() for c in raw):
        raise bad
    try:
        url = urlsplit(raw)
        port = url.port
    except ValueError:
        raise bad from None
    if url.scheme not in DEFAULT_PORTS or not url.hostname or "@" in url.netloc:
        raise bad
    if port == 0:
        raise bad
    return url


def is_internal(url: SplitResult, egress: EgressSettings) -> bool:
    host = _norm_host(url.hostname or "")
    return _host_port(host, url.port or DEFAULT_PORTS[url.scheme]) in egress.internal_allowlist


def https_or_internal(raw: str, field: str, egress: EgressSettings) -> SplitResult:
    """https, or plain http to an INTERNAL_ALLOWLIST host:port (on-prem ArcGIS)."""
    url = checked_url(raw, field)
    if url.scheme != "https" and not is_internal(url, egress):
        raise HTTPException(422, f"{field}: must use https (http only for INTERNAL_ALLOWLIST)")
    return url
