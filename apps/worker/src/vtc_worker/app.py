"""Worker runtime: supervisor + config reload + health + daily maintenance + graceful shutdown,
plus geofence evaluation after fusion (vtc_worker.geofencing)."""

import asyncio
import json
import time
import uuid
from contextlib import suppress
from datetime import UTC, date, datetime

import structlog
from redis.asyncio import Redis
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker
from vtc_api.crud import CHANNEL
from vtc_api.db.maintenance import purge_expired_alerts
from vtc_api.db.models import AuditLog, DataSource
from vtc_api.local import make_engine, make_redis
from vtc_api.net.safe_fetch import EgressSettings
from vtc_api.sources import DbRefreshStore

from vtc_worker import metrics
from vtc_worker.adapters import (
    FUSION_TIER,
    REGISTRY,
    Source,
    TrackAdapter,
    TrackQueue,
    deadline_key,
)
from vtc_worker.aisstream import AisStreamAdapter
from vtc_worker.base_stations import BaseStationAdapter
from vtc_worker.free_feeds import FREE_FEEDS
from vtc_worker.fusion import LOWEST, LiveStore, Rank, TrackMerger
from vtc_worker.geofencing import GeofenceEvaluator
from vtc_worker.receivers import RECEIVERS
from vtc_worker.settings import WorkerSettings
from vtc_worker.sims import SimsAdapter
from vtc_worker.simulator import SimulatorAdapter
from vtc_worker.supervisor import Supervisor

log = structlog.get_logger("vtc_worker")
STATUS_CHANNEL = "source.status"
LISTEN_RETRY_S = 5.0
MAINTENANCE_CHECK_S = 3600.0  # hourly check; the Redis key makes it run once per UTC day
SHUTDOWN_DRAIN_S = 5.0
FUSION_TICK_S = 1.0  # stale sweep cadence when no batch arrives
# Kept past the deadline so a worker that was down then still switches the source off; a source
# disabled while no worker ran keeps a stale auto-off this long (bounded).
DEADLINE_GRACE_S = 3600


class RedisDeadlines:
    """adapters.Deadlines in Redis: epoch values, each expiring DEADLINE_GRACE_S after itself."""

    def __init__(self, redis: Redis) -> None:
        self.redis = redis

    async def get(self, key: str) -> float | None:
        value = await self.redis.get(key)
        return float(value) if value is not None else None

    async def set(self, key: str, at: float, *, nx: bool = False) -> float:
        if await self.redis.set(key, repr(at), nx=nx, exat=int(at) + DEADLINE_GRACE_S):
            return at
        return await self.get(key) or at

    async def clear(self, prefix: str) -> None:
        keys = [k async for k in self.redis.scan_iter(match=f"{prefix}*")]
        if keys:
            await self.redis.delete(*keys)


class Worker:
    def __init__(
        self,
        settings: WorkerSettings,
        egress: EgressSettings | None = None,
        registry: dict[str, type[TrackAdapter]] | None = None,
    ) -> None:
        if registry is None:  # FR-10: the simulator kind exists only with FEATURE_SIMULATOR on
            simulator = (
                {SimulatorAdapter.kind: SimulatorAdapter} if settings.feature_simulator else {}
            )
            registry = (
                REGISTRY
                | FREE_FEEDS
                | RECEIVERS
                | {
                    AisStreamAdapter.kind: AisStreamAdapter,
                    SimsAdapter.kind: SimsAdapter,
                    BaseStationAdapter.kind: BaseStationAdapter,
                }
                | simulator
            )
        self.settings = settings
        self.heartbeat = settings.worker_heartbeat_file
        self.engine = make_engine(settings.database_url.get_secret_value())
        self.db = async_sessionmaker(self.engine, expire_on_commit=False)
        self.redis = make_redis(settings.redis_url.get_secret_value(), decode_responses=True)
        self.queue = TrackQueue(settings.worker_queue_max_tracks)
        self.deadlines = RedisDeadlines(self.redis)
        self.supervisor = Supervisor(
            registry, self.queue, self.report, egress=egress, disable=self.disable_source,
            deadlines=self.deadlines, refresh_stores=lambda sid: DbRefreshStore(self.db, sid),
            redis=self.redis,
        )  # fmt: skip
        self.wake = asyncio.Event()
        self.consumed = 0
        self.ranks: dict[str, Rank] = {}  # NormalizedTrack.source_id -> fusion rank
        self.merger = TrackMerger(settings.fusion_hold_down_s)
        self.store = LiveStore(
            self.redis, self.db, settings.trail_minutes, settings.fusion_stale_after_s,
            settings.fusion_expire_after_s,
        )  # fmt: skip
        self.lags: list[float] = []  # seconds, enqueue -> Redis write, since the last log
        self.geofences = GeofenceEvaluator(self.redis, self.db, settings.fusion_expire_after_s)

    async def run(self, stop: asyncio.Event) -> None:
        """Until `stop` is set, then: stop adapters, drain the queue (bounded), close DB/Redis."""
        self.heartbeat.unlink(missing_ok=True)
        fusion = asyncio.create_task(self.fusion())
        loops = [
            asyncio.create_task(c)
            for c in (
                self.reconcile_loop(),
                self.listen(),
                self.maintain(),
                self.snapshots(),
                self.geofences.run(),
            )  # fmt: skip
        ]
        try:
            await stop.wait()
        finally:
            log.info("worker_stopping")
            for task in loops:
                task.cancel()
            await asyncio.gather(*loops, return_exceptions=True)
            await self.supervisor.stop_all()
            try:
                await asyncio.wait_for(self.queue.join(), SHUTDOWN_DRAIN_S)
            except TimeoutError:
                log.warning("queue_not_drained", batches=self.queue.qsize())
            fusion.cancel()
            await asyncio.gather(fusion, return_exceptions=True)
            try:
                await self.store.snapshot()  # the next start warm-starts from it
            except Exception:
                log.exception("snapshot_failed")
            await self.aclose()
            log.info("worker_stopped", consumed=self.consumed, dropped=self.queue.dropped)

    async def aclose(self) -> None:
        await self.engine.dispose()
        await self.redis.aclose()

    async def load_sources(self) -> list[Source]:
        async with self.db() as session:
            rows = await session.scalars(select(DataSource).where(DataSource.enabled))
            return [
                Source(
                    r.id,
                    r.alias,
                    r.adapter_kind,
                    r.domain,
                    r.endpoint_url,
                    r.config,
                    r.poll_interval_s,
                    r.priority,
                    r.secret_enc,
                )  # fmt: skip
                for r in rows
            ]

    async def reconcile_loop(self) -> None:
        """Full reload on start, on every config.changed and every interval (pub/sub can drop)."""
        while True:
            self.wake.clear()
            evals, self.geofences.durations = sorted(self.geofences.durations), []
            try:
                sources = await self.load_sources()
                self.ranks = {
                    str(s.id): (FUSION_TIER.get(s.adapter_kind, LOWEST[0]), s.priority)
                    for s in sources
                }
                gone = self.supervisor.running - {s.id for s in sources}
                await self.supervisor.reconcile(sources)
                for sid in gone:  # disabled or deleted: a re-enable starts a fresh auto-off
                    await self.deadlines.clear(deadline_key(sid, "off_at"))
                await self.geofences.load()
                lags, self.lags = sorted(self.lags), []
                log.info(
                    "reconciled", running=len(self.supervisor.running), queued=self.queue.qsize(),
                    consumed=self.consumed, dropped=self.queue.dropped,
                    rejected=self.queue.rejected, **self.merger.counts,
                    lag_p50_ms=percentile_ms(lags, 0.5), lag_p95_ms=percentile_ms(lags, 0.95),
                    geofences=len(self.geofences.rules.zones),
                    geofence_eval_p95_ms=percentile_ms(evals, 0.95),
                )  # fmt: skip
            except Exception:
                log.exception("reconcile_failed")
            self.heartbeat.touch()
            with suppress(TimeoutError):
                await asyncio.wait_for(self.wake.wait(), self.settings.worker_reconcile_interval_s)

    async def listen(self) -> None:
        """Any config.changed message triggers a reconcile (one SELECT; payload is not trusted)."""
        while True:
            try:
                async with self.redis.pubsub() as pubsub:
                    await pubsub.subscribe(CHANNEL)
                    self.wake.set()  # catch up on anything missed while unsubscribed
                    async for message in pubsub.listen():
                        if message["type"] == "message":
                            self.wake.set()
            except Exception:
                log.warning("config_listener_failed", retry_in=LISTEN_RETRY_S, exc_info=True)
            await asyncio.sleep(LISTEN_RETRY_S)

    async def report(
        self, source_id: uuid.UUID, state: str, ok_at: datetime | None, error: str | None
    ) -> None:
        """Supervisor status sink: data_sources health columns + `source.status` pub/sub."""
        if state != "stopped":
            values: dict[str, object] = {"last_error": error}
            if ok_at:
                values["last_ok_at"] = ok_at
            async with self.db() as session:
                await session.execute(
                    update(DataSource).where(DataSource.id == source_id).values(**values)
                )
                await session.commit()
        status = {
            "id": str(source_id), "state": state, "last_error": error,
            "last_ok_at": ok_at.isoformat() if ok_at else None,
        }  # fmt: skip
        await self.redis.publish(STATUS_CHANNEL, json.dumps(status))

    async def disable_source(self, source: Source, reason: str) -> None:
        """Adapter-initiated switch-off (e.g. auto_off_minutes). A system action: the audit row has
        no user_id. Idempotent, so a retry after a failed publish writes no second row."""
        async with self.db() as session:
            switched = await session.scalar(
                update(DataSource)
                .where(DataSource.id == source.id, DataSource.enabled)
                .values(enabled=False)
                .returning(DataSource.id)
            )
            if switched:
                session.add(
                    AuditLog(
                        user_id=None,
                        action=f"source.{reason}",
                        entity="data_source",
                        entity_id=str(source.id),
                        before={"enabled": True},
                        after={"enabled": False},
                    )  # fmt: skip
                )
            await session.commit()
        await self.deadlines.clear(deadline_key(source.id, "off_at"))
        log.info("source_disabled", source=source.alias, reason=reason)
        message = {"entity": "data_source", "id": str(source.id), "action": "updated"}
        await self.redis.publish(CHANNEL, json.dumps(message))  # same message as the API's

    async def fusion(self) -> None:
        """Warm start, then per tick: merge every queued batch, one Redis pipeline + delta."""
        try:
            restored = await self.store.warm_start(self.merger, time.time())
            log.info("warm_started", tracks=len(self.merger.latest), restored=restored)
        except Exception:
            log.exception("warm_start_failed")
        while True:
            stamps: list[float] = []
            with suppress(TimeoutError):
                batch = await asyncio.wait_for(self.queue.get(), FUSION_TICK_S)
                while True:
                    stamps.append(self.queue.enqueued_at)
                    now = time.time()
                    for t in batch:
                        self.merger.merge(t, self.ranks.get(t.source_id, LOWEST), now)
                    self.consumed += len(batch)
                    if self.queue.empty():
                        break
                    batch = self.queue.get_nowait()
            try:
                fused = self.merger.accepted  # write() takes it
                await self.store.write(self.merger, time.time())
                self.geofences.feed(fused)  # T-208: evaluated by geofences.run()
                done = time.monotonic()
                self.lags.extend(done - at for at in stamps)
                for at in stamps:
                    metrics.FUSION_LAG.observe(done - at)
            except Exception:
                log.exception("fusion_write_failed")  # this tick's positions are lost, not state
            finally:
                for _ in stamps:
                    self.queue.task_done()

    async def snapshots(self) -> None:
        while True:
            await asyncio.sleep(self.settings.fusion_snapshot_interval_s)
            try:
                await self.store.snapshot()
            except Exception:
                log.exception("snapshot_failed")

    async def purge_once(self, day: date) -> int | None:
        """Purge expired alerts (NFR-6) unless any worker already did it for `day`."""
        key = f"vtc:maintenance:purge_expired_alerts:{day.isoformat()}"
        if not await self.redis.set(key, "1", nx=True, ex=2 * 86400):
            return None
        try:
            async with self.db() as session:
                rows = await purge_expired_alerts(session)
        except BaseException:
            await self.redis.delete(key)  # let the next hourly check retry today
            raise
        log.info("alerts_purged", rows=rows, day=day.isoformat())
        return rows

    async def maintain(self) -> None:
        log.info(
            "maintenance_scheduled", job="purge_expired_alerts", check_every_s=MAINTENANCE_CHECK_S
        )
        while True:
            try:
                await self.purge_once(datetime.now(UTC).date())
            except Exception:
                log.exception("maintenance_failed")
            await asyncio.sleep(MAINTENANCE_CHECK_S)


def percentile_ms(ordered: list[float], q: float) -> float | None:
    return (
        round(ordered[min(len(ordered) - 1, int(q * len(ordered)))] * 1000, 1) if ordered else None
    )
