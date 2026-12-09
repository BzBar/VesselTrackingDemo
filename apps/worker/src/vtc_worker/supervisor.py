"""One supervised asyncio task per enabled source: crash isolation and restart with backoff."""

import asyncio
import random
import re
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import unquote

import structlog
from redis.asyncio import Redis
from vtc_api.net.safe_fetch import EgressSettings

from vtc_worker import metrics
from vtc_worker.adapters import (
    AdapterContext,
    Deadlines,
    Disable,
    RefreshStores,
    Source,
    TrackAdapter,
    TrackQueue,
)

log = structlog.get_logger("vtc_worker.supervisor")
# (source id, "ok" | "error" | "stopped", last_ok_at, last_error)
StatusSink = Callable[[uuid.UUID, str, datetime | None, str | None], Awaitable[None]]
# Userinfo runs to the last `@` before the path, so a raw `@` in a password is cut too.
URL = re.compile(r"([a-zA-Z][\w+.-]*://)(?:[^\s/?#]*@)?([^\s/?#@]+)\S*")
AUTH_SCHEME = re.compile(r"(\b(?:bearer|basic)\s+)\S+", re.IGNORECASE)
# Header values (any scheme, several cookies) are redacted to the end of the line.
HEADER = re.compile(
    r"(\b(?:(?:proxy-)?authorization|(?:set-)?cookie)[\"']?\s*[=:]\s*)[^\r\n]*", re.IGNORECASE
)
SECRET_VALUE = re.compile(
    r"((?:token|api[_-]?key|key|secret|password|passwd|session|bearer)[\"']?\s*[=:]\s*)"
    r"(\"[^\"]*\"|'[^']*'|[^\s,}&;]+)",
    re.IGNORECASE,
)
REDACTED = "[redacted]"
MAX_ERROR = 300


def safe_error(exc: BaseException) -> str:
    """Error text for the DB and UI: URL-decoded (so `apikey%3Dx` is seen), URLs cut to
    scheme://host[:port] (no userinfo, path, query), then credential-looking values redacted:
    `Bearer x`, header lines (`Authorization:`, `Cookie:`), `token=x`, `"password": "a b"`, ..."""
    text = URL.sub(r"\1\2", unquote(f"{type(exc).__name__}: {exc}"))
    for pattern in (AUTH_SCHEME, HEADER, SECRET_VALUE):
        text = pattern.sub(rf"\1{REDACTED}", text)
    return text[:MAX_ERROR]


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
        disable: Disable | None = None,
        deadlines: Deadlines | None = None,
        refresh_stores: RefreshStores | None = None,
        redis: Redis | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter: Callable[[], float] = random.random,
        backoff_base_s: float = 1.0,
        backoff_cap_s: float = 60.0,
        stop_timeout_s: float = 5.0,
    ) -> None:
        self._registry, self._queue, self._report, self._egress = registry, queue, report, egress
        self._disable, self._deadlines, self._refresh_stores = disable, deadlines, refresh_stores
        self._redis = redis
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
                run = self._runs[sid] = Run(
                    s,
                    AdapterContext(
                        s, self._queue, self._egress, self._disable, self._deadlines,
                        self._refresh_stores, self._redis,
                    ),
                )  # fmt: skip
                run.task = asyncio.create_task(self._supervise(run), name=f"adapter:{s.alias}")
                # Start is the baseline: a source that never delivers still ages into the alert.
                metrics.LAST_OK.labels(s.alias, s.adapter_kind).set_to_current_time()
                metrics.POLL_INTERVAL.labels(s.alias, s.adapter_kind).set(s.poll_interval_s or 0)
                log.info("adapter_started", source=s.alias, kind=s.adapter_kind)
        for sid, run in self._runs.items():
            ok = run.ctx.last_ok_at
            if ok and ok != run.reported_ok:
                run.reported_ok = ok
                await self._safe_report(sid, "ok", ok, None)

    async def stop_all(self) -> None:
        await asyncio.gather(*(self._stop(sid) for sid in list(self._runs)))

    async def _stop(self, sid: uuid.UUID) -> None:
        run = self._runs.pop(sid, None)
        if run is None:  # it switched itself off meanwhile (auto-off)
            return
        if run.task:
            run.task.cancel()
            done, _ = await asyncio.wait([run.task], timeout=self._stop_timeout)
            if not done:
                log.error("adapter_stop_timeout", source=run.source.alias)
        log.info("adapter_stopped", source=run.source.alias, kind=run.source.adapter_kind)
        metrics.forget(run.source.alias, run.source.adapter_kind)
        await self._safe_report(sid, "stopped", None, None)

    async def _supervise(self, run: Run) -> None:
        failures = 0
        while True:
            ok_before = run.ctx.last_ok_at
            try:
                await self._registry[run.source.adapter_kind]().run(run.ctx)
                if run.ctx.disabled:  # switched itself off: drop the run, a re-enable starts anew
                    if self._runs.get(run.source.id) is run:
                        del self._runs[run.source.id]
                    log.info(
                        "adapter_stopped", source=run.source.alias, kind=run.source.adapter_kind
                    )
                    metrics.forget(run.source.alias, run.source.adapter_kind)
                    await self._safe_report(run.source.id, "stopped", None, None)
                    return
                error = "adapter returned unexpectedly"
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                error = safe_error(exc)
            # A run that delivered data resets the backoff.
            failures = 1 if run.ctx.last_ok_at != ok_before else failures + 1
            delay = min(self._cap, self._base * 2 ** (failures - 1)) * (0.5 + self._jitter() / 2)
            metrics.ADAPTER_RESTARTS.labels(run.source.alias, run.source.adapter_kind).inc()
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
