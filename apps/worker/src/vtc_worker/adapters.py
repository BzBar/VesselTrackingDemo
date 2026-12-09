"""Adapter contract (SPEC §6.3). vtc_worker.app builds the registry: REGISTRY, the free feeds
(T-203), the own receivers (T-204) and, only when FEATURE_SIMULATOR is on, the dev-only simulator
(T-202)."""

import asyncio
import time
import uuid
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Annotated, Any, Protocol

import structlog
from pydantic import AfterValidator
from redis.asyncio import Redis
from vtc_api.net.oauth import RefreshStore
from vtc_api.net.safe_fetch import EgressSettings
from vtc_domain.models import NormalizedTrack

from vtc_worker import metrics

log = structlog.get_logger("vtc_worker")
Batch = list[NormalizedTrack]
# Fusion (T-206) ranks sources by this tier first (SPEC §6.3: own receiver > commercial > free >
# simulator), then by data_sources.priority (higher wins) within a tier. So free public feeds can
# never outrank own or commercial sources, whatever priority an admin sets. Final order and the
# hold-down / out-of-order rules: vtc_worker.fusion module docstring.
FUSION_TIER = {
    "ais_nmea": 3, "adsb_sbs": 3,
    "commercial_ais": 2, "commercial_adsb": 2, "custom_json": 2, "sims_json": 2,
    "base_station_health": 0,  # no tracks
    "opensky": 1, "adsb_v2": 1, "aisstream": 1,
    "simulator": 0,
}  # fmt: skip


def _bbox(v: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    lat_min, lon_min, lat_max, lon_max = v
    if not (-90 <= lat_min < lat_max <= 90 and -180 <= lon_min < lon_max <= 180):
        raise ValueError("bbox must be [lat_min, lon_min, lat_max, lon_max] within the globe")
    return v


Bbox = Annotated[tuple[float, float, float, float], AfterValidator(_bbox)]  # adapter config


@dataclass(frozen=True)
class Source:
    """One enabled `data_sources` row. Any change to it restarts its adapter."""

    id: uuid.UUID
    alias: str
    adapter_kind: str
    domain: str
    endpoint_url: str | None
    config: dict[str, Any]
    poll_interval_s: int | None
    priority: int
    secret_enc: bytes | None = field(default=None, repr=False)  # Fernet token, decrypted by T-205


class TrackQueue(asyncio.Queue[Batch]):
    """Hand-off to fusion (T-206), bounded by total tracks (a 2,000-track batch is ~2.7 MB).
    Over the cap it drops the OLDEST whole batches, never blocks.

    Live positions: a newer report supersedes an older one, so stale batches are the cheapest
    loss. Blocking would stall every adapter behind one slow consumer, and stalled stream
    adapters (AIS/SBS sockets) would overflow and get disconnected upstream.
    A single batch over the whole cap is rejected, not truncated: feeds emit in a stable order,
    so truncation would hide the same tail tracks every tick without anyone noticing.
    """

    def __init__(self, max_tracks: int) -> None:
        super().__init__()  # unbounded in batches: offer() enforces max_tracks
        self.max_tracks = max_tracks
        self.tracks = 0
        self.dropped = 0  # batches dropped to make room
        self.rejected = 0  # batches over the whole cap
        self.enqueued_at = 0.0  # monotonic put time of the batch get() returned last (fusion lag)
        self._stamps: deque[float] = deque()

    def offer(self, batch: Batch) -> bool:
        if len(batch) > self.max_tracks:
            self.rejected += 1
            metrics.QUEUE_REJECTED.inc()
            return False
        while self.tracks + len(batch) > self.max_tracks:
            self.get_nowait()
            self.task_done()
            self.dropped += 1
            metrics.QUEUE_DROPPED.inc()
        self.put_nowait(batch)
        return True

    def _put(self, item: Batch) -> None:
        self._stamps.append(time.monotonic())
        self.tracks += len(item)
        super()._put(item)

    def _get(self) -> Batch:
        item = super()._get()
        self.tracks -= len(item)
        self.enqueued_at = self._stamps.popleft()
        return item


Disable = Callable[[Source, str], Awaitable[None]]  # (source, reason), e.g. "auto_off"
RefreshStores = Callable[[uuid.UUID], RefreshStore]  # source id -> its OAuth refresh token store


def deadline_key(source_id: uuid.UUID, name: str) -> str:
    return f"vtc:source:{source_id}:{name}"


class Deadlines(Protocol):
    """Per-source epoch deadlines (auto-off, next poll) that outlive worker restarts and new Runs
    (an admin edit restarts the adapter). The worker keeps them in Redis (app.RedisDeadlines)."""

    async def get(self, key: str) -> float | None: ...

    async def set(self, key: str, at: float, *, nx: bool = False) -> float:
        """Store `at`; with nx an existing value wins. Returns the value now stored."""
        ...

    async def clear(self, prefix: str) -> None:
        """Forget every key starting with `prefix`."""
        ...


class MemoryDeadlines:
    """In-process Deadlines: the default without Redis (tests, one context's lifetime)."""

    def __init__(self) -> None:
        self._values: dict[str, float] = {}

    async def get(self, key: str) -> float | None:
        return self._values.get(key)

    async def set(self, key: str, at: float, *, nx: bool = False) -> float:
        if not (nx and key in self._values):
            self._values[key] = at
        return self._values[key]

    async def clear(self, prefix: str) -> None:
        for key in [k for k in self._values if k.startswith(prefix)]:
            del self._values[key]


class AdapterContext:
    """What a running adapter gets, once per enabled source: it outlives crash-restarts.
    emit() also records health for the supervisor."""

    def __init__(
        self,
        source: Source,
        queue: TrackQueue,
        egress: EgressSettings | None = None,
        disable: Disable | None = None,
        deadlines: Deadlines | None = None,
        refresh_stores: RefreshStores | None = None,
        redis: Redis | None = None,
    ) -> None:
        self.source = source
        self.redis = redis  # base station health (DL-11) writes its station list here
        self.egress = egress  # for safe_fetch in HTTP adapters (T-203)
        self.refresh = refresh_stores(source.id) if refresh_stores else None  # OAuth (DL-05)
        self.last_ok_at: datetime | None = None
        self.disabled = False  # set by disable(): the supervisor then drops this run
        self._queue = queue
        self._disable = disable
        self._deadlines = deadlines or MemoryDeadlines()

    def emit(self, batch: Batch) -> None:
        """Hand one poll's or tick's tracks to fusion. An empty batch still counts as healthy."""
        if batch and not self._queue.offer(batch):
            log.warning(
                "batch_rejected", source=self.source.alias, tracks=len(batch),
                max_tracks=self._queue.max_tracks,
            )  # fmt: skip
        self.last_ok_at = datetime.now(UTC)
        labels = (self.source.alias, self.source.adapter_kind)
        metrics.INGEST_TRACKS.labels(*labels).inc(len(batch))
        metrics.LAST_OK.labels(*labels).set(self.last_ok_at.timestamp())

    async def deadline(self, name: str) -> float | None:
        return await self._deadlines.get(deadline_key(self.source.id, name))

    async def set_deadline(self, name: str, at: float, *, nx: bool = False) -> float:
        return await self._deadlines.set(deadline_key(self.source.id, name), at, nx=nx)

    async def disable(self, reason: str) -> None:
        """Switch the source off (enabled=false, audited). The adapter then returns and the
        supervisor drops the run, so re-enabling always starts a new one."""
        if self._disable is None:
            raise RuntimeError("this worker cannot disable sources")
        await self._disable(self.source, reason)
        self.disabled = True


class TrackAdapter(Protocol):
    """Health (last_ok_at / last_error) is tracked by AdapterContext and the supervisor."""

    kind: str

    async def run(self, ctx: AdapterContext) -> None:
        """Poll or stream until cancelled, emitting via ctx.emit(). Raising restarts it."""
        ...


REGISTRY: dict[str, type[TrackAdapter]] = {}  # keyed by data_sources.adapter_kind
