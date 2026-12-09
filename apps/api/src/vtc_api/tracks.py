"""Live tracks (SPEC §5.5, §6.2): REST snapshot and detail, and the `/api/v1/ws` gateway.

Reads the worker's Redis schema (vtc_worker.fusion docstring): `track:{id}` hashes of strings
("" = unknown, numbers as Lua tostring), `tracks:geo`, `trail:{id}` and `tracks.delta`.
Missing or unparseable hashes are skipped.

WebSocket protocol, JSON text frames only:
  client: {"type": "subscribe", "bbox": [west, south, east, north], "filters": {"domain": ..}}
          {"type": "unsubscribe"} | {"type": "ping"}
  server: {"type": "tracks.snapshot", "tracks": [Track], "removed": [id], "truncated": bool}
          {"type": "tracks.delta", "ts": ms, "upserts": [Track], "stale": [id], "removed": [id]}
          {"type": "pong"} | {"type": "error", "message": str}
          {"type": "alert.new" | "alert.updated", "alert": AlertOut}
          (vtc_api.alerts; Redis `alerts.new` / `alerts.updated`; users with ALERTS_VIEW)
A snapshot replaces the client's tracks; its `removed` lists ids sent before that are now
outside. Deltas are coalesced per track and sent at most once per FLUSH_S, only for tracks
inside the bbox; a track that leaves it is sent in `removed`.
Close codes: 4401 session gone, 4403 permission gone, 1008 rate limit, 1009 message too big,
1003 binary frame, 1013 client too slow (a send blocked SEND_TIMEOUT_S; pending deltas coalesce
meanwhile). The session is re-checked every REVALIDATE_S without refreshing its idle timer: an
open socket is not activity, so a map left alone signs out after SESSION_IDLE_MINUTES (4401).
More than WS_MAX_SOCKETS_PER_SESSION sockets for one session are refused (1008, HTTP 403 before
accept); the count is per process. Protocol pings: uvicorn.

One Hub per process holds the only Redis subscription and fans out to its sockets, so each
uvicorn worker serves its own sockets with no shared state. Its client never retries silently:
a dropped connection raises, and every socket then gets a fresh snapshot (resync).
"""

import asyncio
import contextlib
import json
import math
import re
import time
from collections import deque
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Annotated, Any, Literal, get_args

import structlog
from fastapi import APIRouter, Depends, Path, Query, Request, WebSocket, WebSocketException
from prometheus_client import Gauge
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    TypeAdapter,
    ValidationError,
    field_validator,
)
from redis.asyncio import Redis
from redis.asyncio.retry import Retry
from redis.backoff import NoBackoff
from starlette.exceptions import HTTPException
from starlette.websockets import WebSocketDisconnect
from vtc_domain.models import AssetDomain

from vtc_api.alerts import CHANNEL as ALERTS_CHANNEL
from vtc_api.alerts import UPDATED_CHANNEL as ALERTS_UPDATED_CHANNEL
from vtc_api.alerts import AlertOut
from vtc_api.auth import CurrentUser
from vtc_api.local import make_redis
from vtc_api.rbac import Permission, permissions_of, require, require_ws

log = structlog.get_logger("vtc_api.tracks")
router = APIRouter(prefix="/tracks", tags=["tracks"])
ws_router = APIRouter()
Viewer = Annotated[CurrentUser, Depends(require(Permission.MAP_VIEW))]
GUARD = require_ws(Permission.MAP_VIEW)
WS_CLIENTS = Gauge("vtc_ws_clients", "Open live-track WebSockets in this process")

GEO, DELTA_CHANNEL = "tracks:geo", "tracks.delta"
# vtc_worker.fusion.track_key: `domain:identifier`, identifier in [0-9a-z~._-]{1,64}
TRACK_ID = rf"^({'|'.join(get_args(AssetDomain))}):[0-9a-z~._-]{{1,64}}$"
GEO_MAX_LAT = 85.05112878  # Redis GEO limit
EARTH_M = 6372797.560856  # Redis GEO earth radius
MAX_SPAN_DEG = 60.0  # per bbox side; the whole Thai EEZ is ~15 x 20 degrees
MAX_TRAIL_IDS = 500
TRAIL_SAMPLES, TRAIL_SAMPLE_MS = 15, 10_000  # the map's dot trail: a dot per 10 s, 2.5 minutes
TRAIL_SCAN = 30  # newest entries read per track (10 s steps, with slack for gaps)
MAX_TRACKS = 5000  # per snapshot (NFR-1: 2,000 tracks)
FLUSH_S = 1.0
SEND_TIMEOUT_S = 10.0
REVALIDATE_S = 60.0
RATE_WINDOW_S, RATE_MAX = 10.0, 20  # inbound messages per connection
MAX_MESSAGE_CHARS = 4096  # uvicorn --ws-max-size caps the frame itself
RETRY_S = 1.0
MAX_PENDING_ALERTS = 100  # per socket; older ones drop (GET /alerts has them all)
ALERT_EVENTS = {ALERTS_CHANNEL: "alert.new", ALERTS_UPDATED_CHANNEL: "alert.updated"}


class Track(BaseModel):
    id: str
    domain: AssetDomain
    identifier: str
    source_id: str | None = None
    ts: int = Field(description="Report time, epoch ms")
    lat: FiniteFloat = Field(ge=-90, le=90)
    lon: FiniteFloat = Field(ge=-180, le=180)
    speed_kts: FiniteFloat | None = None
    heading_deg: FiniteFloat | None = None
    altitude_ft: FiniteFloat | None = None
    callsign: str | None = None
    name: str | None = None
    nav_status: str | None = None
    destination: str | None = None
    vessel_type: int | None = Field(default=None, ge=1, le=99, description="AIS ship type code")
    stale: bool = False
    old_data: bool = Field(default=False, description="Source flags the report as old (ghost)")

    @field_validator("ts", mode="before")
    @classmethod
    def epoch_ms(cls, v: object) -> object:
        return int(float(v)) if isinstance(v, str) else v  # Lua tostring may print 1.7e+12


FIELDS = list(Track.model_fields)


class TrailPoint(BaseModel):
    ts: int
    lat: FiniteFloat
    lon: FiniteFloat


class TrackDetail(Track):
    trail: list[TrailPoint] = Field(description="Newest first, up to 30 minutes")


class TrackList(BaseModel):
    tracks: list[Track]
    truncated: bool = Field(description=f"More than {MAX_TRACKS} tracks matched")


def parse_track(raw: Mapping[str, Any]) -> Track | None:
    try:
        return Track.model_validate({k: v for k, v in raw.items() if v not in ("", None)})
    except (ValidationError, OverflowError):  # OverflowError: ts "inf" in epoch_ms
        return None


def check_bbox(b: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    w, s, e, n = b
    if not (-180 <= w < e <= 180 and -GEO_MAX_LAT <= s < n <= GEO_MAX_LAT):
        raise ValueError(
            f"bbox must be west,south,east,north with west < east, south < north, "
            f"lon within ±180 and lat within ±{GEO_MAX_LAT}"
        )
    if e - w > MAX_SPAN_DEG or n - s > MAX_SPAN_DEG:
        raise ValueError(f"bbox sides may span at most {MAX_SPAN_DEG:g} degrees")
    return b


BBox = Annotated[
    tuple[FiniteFloat, FiniteFloat, FiniteFloat, FiniteFloat], AfterValidator(check_bbox)
]
BBOX = TypeAdapter(BBox)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Filters(Strict):
    domain: AssetDomain | None = None


class Subscribe(Strict):
    type: Literal["subscribe"]
    bbox: BBox
    filters: Filters = Filters()


class Command(Strict):
    type: Literal["unsubscribe", "ping"]


INBOUND: TypeAdapter[Subscribe | Command] = TypeAdapter(
    Annotated[Subscribe | Command, Field(discriminator="type")]
)


def inside(t: Track, sub: Subscribe) -> bool:
    w, s, e, n = sub.bbox
    domain = sub.filters.domain
    return w <= t.lon <= e and s <= t.lat <= n and (domain is None or t.domain == domain)


async def search(redis: Redis, sub: Subscribe) -> tuple[list[Track], bool]:
    """Tracks inside the bbox: GEOSEARCH BYBOX, then one pipelined HMGET per hit."""
    w, s, e, n = sub.bbox
    # BYBOX is metres around a centre and checks longitude distance at each point's latitude:
    # size it at the parallel nearest the equator to cover the box, then filter exactly.
    widest = 0.0 if s <= 0 <= n else min(abs(s), abs(n))
    width = math.radians(e - w) * EARTH_M * math.cos(math.radians(widest)) * 1.01 + 1
    height = math.radians(n - s) * EARTH_M * 1.01 + 1
    hits: list[str] = await redis.geosearch(  # type: ignore[assignment]  # decode_responses
        GEO,
        longitude=(w + e) / 2,
        latitude=(s + n) / 2,
        width=width,
        height=height,
        unit="m",
        sort="ASC",
        count=MAX_TRACKS + 1,
    )
    truncated, hits = len(hits) > MAX_TRACKS, hits[:MAX_TRACKS]
    async with redis.pipeline(transaction=False) as pipe:
        for tid in hits:
            pipe.hmget(f"track:{tid}", FIELDS)
        rows = await pipe.execute()
    tracks = [t for row in rows if (t := parse_track(dict(zip(FIELDS, row, strict=True))))]
    return [t for t in tracks if inside(t, sub)], truncated


@router.get("")
async def list_tracks(
    request: Request,
    _: Viewer,
    bbox: Annotated[str, Query(max_length=200, description="west,south,east,north in degrees")],
    domain: AssetDomain | None = None,
) -> TrackList:
    try:
        box = BBOX.validate_python(tuple(bbox.split(",")))
    except ValidationError as exc:
        message = "; ".join(e["msg"] for e in exc.errors(include_input=False, include_url=False))
        raise HTTPException(422, f"bbox: {message}") from None
    sub = Subscribe(type="subscribe", bbox=box, filters=Filters(domain=domain))
    tracks, truncated = await search(request.app.state.redis, sub)
    return TrackList(tracks=tracks, truncated=truncated)


def parse_point(entry: str) -> TrailPoint | None:
    try:  # "ts,lat,lon"
        return TrailPoint.model_validate(
            dict(zip(("ts", "lat", "lon"), entry.split(","), strict=False))
        )
    except ValidationError:
        return None


def parse_trail(entries: list[str]) -> list[TrailPoint]:
    return [p for e in entries if (p := parse_point(e))]


def trail_samples(entries: list[str]) -> list[TrailPoint]:
    """Newest first: the newest point, then each next one at least 10 s older (cap 15).

    Parses only what it keeps and stops at the cap."""
    out: list[TrailPoint] = []
    for entry in entries:
        p = parse_point(entry)
        if p and (not out or p.ts <= out[-1].ts - TRAIL_SAMPLE_MS):
            out.append(p)
            if len(out) == TRAIL_SAMPLES:
                break
    return out


class TrailSet(BaseModel):
    trails: dict[str, list[TrailPoint]] = Field(
        description=f"Track id to up to {TRAIL_SAMPLES} ten-second samples, newest first"
    )


@router.get("/trails")
async def get_trails(
    request: Request,
    _: Viewer,
    ids: Annotated[
        str, Query(max_length=MAX_TRAIL_IDS * 70, description="Comma-separated track ids")
    ],
) -> TrailSet:
    wanted = ids.split(",")
    if len(wanted) > MAX_TRAIL_IDS or not all(re.fullmatch(TRACK_ID, i) for i in wanted):
        raise HTTPException(422, f"ids: 1 to {MAX_TRAIL_IDS} valid track ids")
    wanted = list(dict.fromkeys(wanted))
    async with request.app.state.redis.pipeline(transaction=False) as pipe:
        for tid in wanted:
            pipe.lrange(f"trail:{tid}", 0, TRAIL_SCAN - 1)
        rows = await pipe.execute()
    samples = {tid: trail_samples(row) for tid, row in zip(wanted, rows, strict=True)}
    return TrailSet(trails={tid: s for tid, s in samples.items() if s})


@router.get("/{track_id}")
async def get_track(
    request: Request, _: Viewer, track_id: Annotated[str, Path(pattern=TRACK_ID)]
) -> TrackDetail:
    async with request.app.state.redis.pipeline(transaction=False) as pipe:
        pipe.hmget(f"track:{track_id}", FIELDS)
        pipe.lrange(f"trail:{track_id}", 0, -1)
        row, trail = await pipe.execute()
    track = parse_track(dict(zip(FIELDS, row, strict=True)))
    if track is None:
        raise HTTPException(404, "Track not found")
    points = parse_trail(trail)
    return TrackDetail(**track.model_dump(), trail=points)


@dataclass(frozen=True)
class Delta:
    upserts: list[tuple[Track, str]]  # parsed, and its JSON (encoded once for every socket)
    stale: list[str]
    removed: list[str]


def parse_delta(data: str) -> Delta | None:
    try:
        raw = json.loads(data)
        upserts = [(t, t.model_dump_json()) for u in raw["upserts"] if (t := parse_track(u))]
        return Delta(upserts, [str(i) for i in raw["stale"]], [str(i) for i in raw["removed"]])
    except (ValueError, KeyError, TypeError, AttributeError, OverflowError):
        log.warning("bad_delta_message")
        return None


def alert_frame(data: str, event: str) -> str | None:
    """Validated alert.new/alert.updated frame for an alerts message, encoded once for all."""
    try:
        alert = AlertOut.model_validate_json(data)
    except ValidationError:
        log.warning("bad_alert_message")
        return None
    return f'{{"type":"{event}","alert":{alert.model_dump_json()}}}'


class Conn:
    """One socket: its subscription, the track ids the client holds, and pending changes."""

    def __init__(self, ws: WebSocket, redis: Redis, user: CurrentUser) -> None:
        self.ws, self.redis, self.user = ws, redis, user
        self.session_id = user.session_id
        self.sub: Subscribe | None = None
        self.visible: set[str] = set()
        self.upserts: dict[str, str] = {}
        self.stale: set[str] = set()
        self.removed: set[str] = set()
        self.backlog: list[Delta] | None = None  # deltas held while a snapshot loads
        self.resync = False  # the Hub missed deltas: send a fresh snapshot
        self.alerts: deque[str] = deque(maxlen=MAX_PENDING_ALERTS)  # encoded alert.* frames
        self.lock = asyncio.Lock()  # one send at a time, snapshot and deltas in order

    async def send(self, text: str) -> None:
        try:
            async with asyncio.timeout(SEND_TIMEOUT_S):
                await self.ws.send_text(text)
        except TimeoutError:
            raise WebSocketException(1013, "Client too slow") from None

    def drop(self, tid: str) -> None:
        self.visible.discard(tid)
        self.upserts.pop(tid, None)
        self.stale.discard(tid)
        self.removed.add(tid)

    def apply(self, d: Delta, seen: Mapping[str, int] | None = None) -> None:
        """Fold a delta into the pending changes (called by the Hub, no awaits)."""
        if self.backlog is not None:
            self.backlog.append(d)
            return
        if self.sub is None:
            return
        for t, raw in d.upserts:
            if seen and t.ts <= seen.get(t.id, -1):
                continue  # the snapshot already holds this report or a newer one
            if inside(t, self.sub):
                self.visible.add(t.id)
                self.upserts[t.id] = raw
                self.stale.discard(t.id)
                self.removed.discard(t.id)
            elif t.id in self.visible:
                self.drop(t.id)
        self.stale.update(i for i in d.stale if i in self.visible)
        for tid in d.removed:
            if tid in self.visible:
                self.drop(tid)

    async def subscribe(self, sub: Subscribe) -> None:
        async with self.lock:
            self.sub, self.backlog = sub, []
            try:
                tracks, truncated = await search(self.redis, sub)
            finally:
                backlog, self.backlog = self.backlog, None
            known = self.visible | self.removed
            self.visible = {t.id for t in tracks}
            self.upserts.clear()
            self.stale.clear()
            self.removed.clear()
            seen = {t.id: t.ts for t in tracks}
            for d in backlog:
                self.apply(d, seen)
            body = ",".join(t.model_dump_json() for t in tracks)
            removed = json.dumps(sorted(known - self.visible))
            await self.send(
                f'{{"type":"tracks.snapshot","tracks":[{body}],"removed":{removed},'
                f'"truncated":{json.dumps(truncated)}}}'
            )

    def alert(self, frame: str) -> None:
        """Queue an alert frame if the user may see alerts (called by the Hub, no awaits)."""
        if Permission.ALERTS_VIEW in permissions_of(self.user.roles):
            self.alerts.append(frame)

    async def flush(self) -> None:
        async with self.lock:
            while self.alerts:
                await self.send(self.alerts.popleft())
            if not (self.upserts or self.stale or self.removed):
                return
            body = ",".join(self.upserts.values())
            stale, removed = json.dumps(sorted(self.stale)), json.dumps(sorted(self.removed))
            self.upserts, self.stale, self.removed = {}, set(), set()
            await self.send(
                f'{{"type":"tracks.delta","ts":{int(time.time() * 1000)},"upserts":[{body}],'
                f'"stale":{stale},"removed":{removed}}}'
            )

    async def flush_loop(self) -> None:
        while True:
            await asyncio.sleep(FLUSH_S)
            if self.resync and self.sub is not None:
                self.resync = False
                await self.subscribe(self.sub)
            await self.flush()

    async def receive_loop(self) -> None:
        window, count = 0.0, 0
        while True:
            message = await self.ws.receive()
            if message["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(message.get("code", 1000))
            now = time.monotonic()
            if now - window > RATE_WINDOW_S:
                window, count = now, 0
            count += 1
            if count > RATE_MAX:
                raise WebSocketException(1008, "Rate limit")
            text = message.get("text")
            if text is None:
                raise WebSocketException(1003, "Text frames only")
            if len(text) > MAX_MESSAGE_CHARS:
                raise WebSocketException(1009, "Message too big")
            try:
                msg = INBOUND.validate_json(text)
            except ValidationError as exc:
                errors = exc.errors(include_input=False, include_url=False)
                detail = "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in errors)
                await self.send(json.dumps({"type": "error", "message": detail}))
                continue
            if isinstance(msg, Subscribe):
                await self.subscribe(msg)
            elif msg.type == "ping":
                async with self.lock:
                    await self.send('{"type":"pong"}')
            else:
                async with self.lock:  # the client drops its tracks itself
                    self.sub = None
                    self.visible, self.upserts, self.stale, self.removed = set(), {}, set(), set()

    async def revalidate_loop(self) -> None:
        while True:
            await asyncio.sleep(REVALIDATE_S)
            # Signed out, idle, disabled or role removed: WebSocketException. Roles may change.
            self.user = await GUARD(self.ws)


class Hub:
    """The process's only `tracks.delta` and `alerts.*` subscriber, fanning each message out
    to its sockets (alerts only to users holding ALERTS_VIEW; the socket needs MAP_VIEW)."""

    def __init__(self, redis_url: str) -> None:
        # No silent reconnect: redis-py's default Retry would resubscribe without telling us,
        # and deltas published during the gap would be lost (ghost tracks).
        self.redis = make_redis(redis_url, decode_responses=True, retry=Retry(NoBackoff(), 0))
        self.conns: set[Conn] = set()

    async def aclose(self) -> None:
        await self.redis.aclose()

    async def run(self) -> None:
        while True:
            try:
                async with self.redis.pubsub(ignore_subscribe_messages=True) as pubsub:
                    await pubsub.subscribe(DELTA_CHANNEL, *ALERT_EVENTS)
                    for conn in self.conns:  # deltas published while (re)connecting are lost
                        conn.resync = True
                    async for message in pubsub.listen():
                        if event := ALERT_EVENTS.get(message["channel"]):
                            if (frame := alert_frame(message["data"], event)) is not None:
                                for conn in self.conns:
                                    conn.alert(frame)
                        elif (d := parse_delta(message["data"])) is not None:
                            for conn in self.conns:
                                conn.apply(d)
            except Exception:
                log.warning("delta_subscriber_failed", exc_info=True)
                await asyncio.sleep(RETRY_S)


@ws_router.websocket("/ws")
async def live(websocket: WebSocket, user: Annotated[CurrentUser, Depends(GUARD)]) -> None:
    hub: Hub = websocket.app.state.hub
    cap = websocket.app.state.settings.ws_max_sockets_per_session
    # Counted and registered with no await in between: parallel handshakes cannot both pass.
    if sum(c.session_id == user.session_id for c in hub.conns) >= cap:
        raise WebSocketException(1008, "Too many sockets for this session")
    conn = Conn(websocket, websocket.app.state.redis, user)
    hub.conns.add(conn)
    WS_CLIENTS.inc()
    tasks: list[asyncio.Task[None]] = []
    try:
        await websocket.accept()
        loops = (conn.receive_loop(), conn.flush_loop(), conn.revalidate_loop())
        tasks = [asyncio.create_task(loop) for loop in loops]
        done, _pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        hub.conns.discard(conn)
        WS_CLIENTS.dec()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    exc = next(iter(done)).exception()
    if isinstance(exc, WebSocketDisconnect):
        return
    if not isinstance(exc, WebSocketException):
        log.error("websocket_failed", exc_info=exc)
    code = exc.code if isinstance(exc, WebSocketException) else 1011
    with contextlib.suppress(Exception):
        async with asyncio.timeout(SEND_TIMEOUT_S):
            await websocket.close(code)
