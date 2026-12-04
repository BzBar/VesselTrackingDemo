"""Adapter contract (SPEC §6.3). T-203..T-205 add concrete adapters to REGISTRY; the dev-only
simulator (T-202) is added by vtc_worker.app only when FEATURE_SIMULATOR is on."""

import asyncio
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol

from vtc_api.net.safe_fetch import EgressSettings
from vtc_domain.models import NormalizedTrack

Batch = list[NormalizedTrack]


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
    """Bounded hand-off to fusion (T-206). Full queue drops the OLDEST batch, never blocks.

    Live positions: a newer report supersedes an older one, so stale batches are the cheapest
    loss. Blocking would stall every adapter behind one slow consumer, and stalled stream
    adapters (AIS/SBS sockets) would overflow and get disconnected upstream.
    """

    dropped = 0

    def offer(self, batch: Batch) -> None:
        if self.full():
            self.get_nowait()
            self.task_done()
            self.dropped += 1
        self.put_nowait(batch)


class AdapterContext:
    """What a running adapter gets. emit() also records health for the supervisor."""

    def __init__(
        self, source: Source, queue: TrackQueue, egress: EgressSettings | None = None
    ) -> None:
        self.source = source
        self.egress = egress  # for safe_fetch in HTTP adapters (T-203)
        self.last_ok_at: datetime | None = None
        self._queue = queue

    def emit(self, batch: Batch) -> None:
        if batch:
            self._queue.offer(batch)
            self.last_ok_at = datetime.now(UTC)


class TrackAdapter(Protocol):
    """Health (last_ok_at / last_error) is tracked by AdapterContext and the supervisor."""

    kind: str

    async def run(self, ctx: AdapterContext) -> None:
        """Poll or stream until cancelled, emitting via ctx.emit(). Raising restarts it."""
        ...


REGISTRY: dict[str, type[TrackAdapter]] = {}  # keyed by data_sources.adapter_kind
