"""Base station health (DL-11): `GET /api/v1/base-stations`.

The worker (vtc_worker.base_stations) writes each source's latest station list to Redis under
`vtc:base-stations:{source_id}` with a TTL, so a stopped or removed source fades out by itself.
This reads every such key and answers the merged list.
"""

import json
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel

from vtc_api.auth import CurrentUser
from vtc_api.rbac import Permission, require

router = APIRouter(prefix="/base-stations", tags=["base-stations"])
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
KEY = "vtc:base-stations:"


class Station(BaseModel):
    id: str
    name: str
    status: Literal["green", "yellow", "red"]
    lastUpdate: str
    ageMins: int


class StationsOut(BaseModel):
    stations: list[Station]
    updatedAt: str | None


@router.get("")
async def list_base_stations(request: Request, _: Viewer) -> StationsOut:
    redis = request.app.state.redis
    stations: list[Station] = []
    updated: list[str] = []
    async for key in redis.scan_iter(match=f"{KEY}*"):
        raw = await redis.get(key)
        try:
            held: dict[str, Any] = json.loads(raw) if raw else {}
            stations += [Station.model_validate(s) for s in held["stations"]]
            updated.append(held["updatedAt"])
        except (ValueError, KeyError, TypeError):
            continue  # a half-written or foreign value is skipped
    stations.sort(key=lambda s: s.name)
    return StationsOut(stations=stations, updatedAt=max(updated, default=None))
