"""One supervised asyncio task per enabled source: crash isolation and restart with backoff."""

import asyncio
import random
import re
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import datetime

import structlog
from vtc_api.net.safe_fetch import EgressSettings

from vtc_worker.adapters import AdapterContext, Source, TrackAdapter, TrackQueue

log = structlog.get_logger("vtc_worker.supervisor")
# (source id, "ok" | "error" | "stopped", last_ok_at, last_error)
StatusSink = Callable[[uuid.UUID, str, datetime | None, str | None], Awaitable[None]]
URL = re.compile(r"([a-zA-Z][\w+.-]*://)(?:[^\s/@]*@)?([^\s/?#@]+)\S*")
MAX_ERROR = 300


def safe_error(exc: BaseException) -> str:
    """Error text for the DB and UI: URLs cut to scheme://host (no userinfo, path, query)."""
    return URL.sub(r"\1\2", f"{type(exc).__name__}: {exc}")[:MAX_ERROR]


@dataclass
class Run:
    source: Source
    ctx: AdapterContext
    task: asyncio.Task[None] | None = None
    reported_ok: datetime | None = None


class Supervisor:
    def __init__(
        self,
        registry: dict[str, type[TrackAdapter]],
        queue: TrackQueue,
        report: StatusSink,
        *,
        egress: EgressSettings | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter: Callable[[], float] = random.random,
        backoff_base_s: float = 1.0,
        backoff_cap_s: float = 60.0,
        stop_timeout_s: float = 5.0,
    ) -> None:
        self._registry, self._queue, self._report, self._egress = registry, queue, report, egress
        self._sleep, self._jitter = sleep, jitter
        self._base, self._cap, self._stop_timeout = backoff_base_s, backoff_cap_s, stop_timeout_s
        self._runs: dict[uuid.UUID, Run] = {}
        self._unknown: set[str] = set()

    @property
    def running(self) -> set[uuid.UUID]:
        return set(self._runs)

    async def reconcile(self, sources: Iterable[Source]) -> None:
        """Make the running set match the enabled sources, then report fresh last_ok_at."""
        wanted = {}
        for s in sources:
            if s.adapter_kind in self._registry:
                wanted[s.id] = s
            elif s.adapter_kind not in self._unknown:
                self._unknown.add(s.adapter_kind)
                log.warning("adapter_kind_unavailable", kind=s.adapter_kind)
        stale = [sid for sid, run in self._runs.items() if wanted.get(sid) != run.source]
        await asyncio.gather(*(self._stop(sid) for sid in stale))
        for sid, s in wanted.items():
            if sid not in self._runs:
                run = self._runs[sid] = Run(s, AdapterContext(s, self._queue, self._egress))
                run.task = asyncio.create_task(self._supervise(run), name=f"adapter:{s.alias}")
                log.info("adapter_started", source=s.alias, kind=s.adapter_kind)
        for sid, run in self._runs.items():
            ok = run.ctx.last_ok_at
            if ok and ok != run.reported_ok:
                run.reported_ok = ok
                await self._safe_report(sid, "ok", ok, None)

    async def stop_all(self) -> None:
        await asyncio.gather(*(self._stop(sid) for sid in list(self._runs)))

    async def _stop(self, sid: uuid.UUID) -> None:
        run = self._runs.pop(sid)
        if run.task:
            run.task.cancel()
            done, _ = await asyncio.wait([run.task], timeout=self._stop_timeout)
            if not done:
                log.error("adapter_stop_timeout", source=run.source.alias)
        log.info("adapter_stopped", source=run.source.alias, kind=run.source.adapter_kind)
        await self._safe_report(sid, "stopped", None, None)

    async def _supervise(self, run: Run) -> None:
        failures = 0
        while True:
            ok_before = run.ctx.last_ok_at
            try:
                await self._registry[run.source.adapter_kind]().run(run.ctx)
                error = "adapter returned unexpectedly"
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                error = safe_error(exc)
            # A run that delivered data resets the backoff.
            failures = 1 if run.ctx.last_ok_at != ok_before else failures + 1
            delay = min(self._cap, self._base * 2 ** (failures - 1)) * (0.5 + self._jitter() / 2)
            log.warning("adapter_crashed", source=run.source.alias, error=error, restart_in=delay)
            run.reported_ok = run.ctx.last_ok_at  # sent with the error, so no later "ok" masks it
            await self._safe_report(run.source.id, "error", run.reported_ok, error)
            await self._sleep(delay)

    async def _safe_report(
        self, sid: uuid.UUID, state: str, ok: datetime | None, err: str | None
    ) -> None:
        try:
            await self._report(sid, state, ok, err)
        except Exception:  # DB/Redis down must not kill supervision; next reconcile retries ok
            log.warning("source_status_failed", source_id=str(sid), state=state, exc_info=True)
