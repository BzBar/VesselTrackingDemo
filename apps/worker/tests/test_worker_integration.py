"""Worker against real PostGIS + Redis (testcontainers), DB access as runtime role vtc_app."""

import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator, Callable, Iterator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr
from redis.asyncio import Redis
from sqlalchemy import make_url, text
from sqlalchemy.ext.asyncio import create_async_engine
from test_supervisor import Streamer, track
from testcontainers.community.postgres import PostgresContainer
from testcontainers.community.redis import RedisContainer
from vtc_api.db.__main__ import main as alembic_cli
from vtc_worker.adapters import AdapterContext, TrackAdapter, deadline_key
from vtc_worker.app import Worker
from vtc_worker.settings import WorkerSettings

pytestmark = pytest.mark.integration
IMAGE = "postgis/postgis:16-3.5"  # same as infra/compose/compose.yml
APP_PASSWORD = "worker-app-role-pw"


@pytest.fixture(scope="module")
def owner_url() -> Iterator[str]:
    container = PostgresContainer(IMAGE, driver="asyncpg").with_kwargs(platform="linux/amd64")
    with container as pg, pytest.MonkeyPatch.context() as mp:
        url = pg.get_connection_url()
        mp.setenv("DATABASE_URL", url)
        mp.setenv("VTC_APP_DB_PASSWORD", APP_PASSWORD)
        alembic_cli(["upgrade", "head"])
        yield url


@pytest.fixture(scope="module")
def redis_url() -> Iterator[str]:
    with RedisContainer("redis:7-alpine") as r:
        yield f"redis://{r.get_container_host_ip()}:{r.get_exposed_port(6379)}/0"


@pytest.fixture
async def sql(owner_url: str) -> AsyncIterator[Callable[..., Any]]:
    engine = create_async_engine(owner_url)

    async def run(statement: str, **params: Any) -> Any:
        async with engine.begin() as conn:
            result = await conn.execute(text(statement), params)
            return result.all() if result.returns_rows else None

    await run("DELETE FROM data_sources")
    await run("DELETE FROM alerts")
    yield run
    await engine.dispose()


@pytest.fixture
def make_worker(owner_url: str, redis_url: str, tmp_path: Path) -> Callable[..., Worker]:
    app_url = make_url(owner_url).set(username="vtc_app", password=APP_PASSWORD)

    def make(
        registry: dict[str, type[TrackAdapter]] | None,
        reconcile_s: float = 300,
        feature_simulator: bool = False,
    ) -> Worker:
        settings = WorkerSettings(
            database_url=SecretStr(app_url.render_as_string(hide_password=False)),
            redis_url=SecretStr(redis_url),
            worker_reconcile_interval_s=reconcile_s,
            worker_heartbeat_file=tmp_path / "hb",
            feature_simulator=feature_simulator,
        )
        return Worker(settings, registry=registry)

    return make


async def add_source(sql: Callable[..., Any], kind: str = "simulator") -> uuid.UUID:
    rows = await sql(
        "INSERT INTO data_sources (alias, adapter_kind, domain) VALUES (:a, :k, 'vessel')"
        " RETURNING id",
        a=f"src-{uuid.uuid4().hex[:6]}", k=kind,
    )  # fmt: skip
    return uuid.UUID(str(rows[0][0]))


async def until(check: Callable[[], Any], timeout: float = 10) -> float:
    start = time.monotonic()
    while not await check() if asyncio.iscoroutinefunction(check) else not check():
        assert time.monotonic() - start < timeout, "timed out"
        await asyncio.sleep(0.05)
    return time.monotonic() - start


@pytest.mark.parametrize("via", ["config.changed", "periodic reconcile"])
async def test_toggling_a_source_starts_and_stops_its_adapter_within_10s(
    sql: Callable[..., Any], make_worker: Callable[..., Worker], redis_url: str, via: str
) -> None:
    sid = await add_source(sql)
    worker = make_worker({"simulator": Streamer}, reconcile_s=300 if via == "config.changed" else 1)
    Streamer.started = Streamer.cancelled = 0
    stop = asyncio.Event()
    running = asyncio.create_task(worker.run(stop))
    redis = Redis.from_url(redis_url)

    async def toggle(enabled: bool) -> None:
        await sql("UPDATE data_sources SET enabled = :e WHERE id = :id", e=enabled, id=sid)
        if via == "config.changed":
            msg = {"entity": "data_source", "id": str(sid), "action": "updated"}
            await redis.publish("config.changed", json.dumps(msg))

    try:
        await until(lambda: worker.heartbeat.exists())  # first reconcile done, listener up
        await asyncio.sleep(0.2)
        await toggle(True)
        assert await until(lambda: Streamer.started == 1) < 10
        if via == "periodic reconcile":  # the next tick writes health as vtc_app

            async def last_ok() -> bool:
                q = "SELECT last_ok_at, last_error FROM data_sources WHERE id = :id"
                ok, err = (await sql(q, id=sid))[0]
                return ok is not None and err is None

            await until(last_ok)
        off_key = deadline_key(sid, "off_at:5")
        await worker.deadlines.set(off_key, time.time() + 300)
        await toggle(False)
        assert await until(lambda: Streamer.cancelled == 1) < 10

        async def off_at_cleared() -> bool:  # disabled: a re-enable starts a fresh countdown
            return await worker.deadlines.get(off_key) is None

        await until(off_at_cleared)
    finally:
        stop.set()
        await asyncio.wait_for(running, 15)
        await redis.aclose()


async def test_crash_writes_sanitised_error_and_publishes_status(
    sql: Callable[..., Any], make_worker: Callable[..., Worker], redis_url: str
) -> None:
    class Crasher:
        kind = "opensky"

        async def run(self, ctx: AdapterContext) -> None:
            raise RuntimeError("GET https://bob:hunter2@feed.test/v1?apikey=s3cr3t failed")

    sid = await add_source(sql, "opensky")
    await sql("UPDATE data_sources SET enabled = true WHERE id = :id", id=sid)
    redis = Redis.from_url(redis_url, decode_responses=True)
    ps = redis.pubsub()
    await ps.subscribe("source.status")
    stop = asyncio.Event()
    running = asyncio.create_task(make_worker({"opensky": Crasher}).run(stop))
    try:
        msg = None
        while msg is None or msg["type"] != "message":
            msg = await ps.get_message(timeout=10)
        status = json.loads(msg["data"])
        assert status["id"] == str(sid) and status["state"] == "error"
        assert status["last_error"] == "RuntimeError: GET https://feed.test failed"
        rows = await sql("SELECT last_error FROM data_sources WHERE id = :id", id=sid)
        assert rows[0][0] == status["last_error"]
    finally:
        stop.set()
        await asyncio.wait_for(running, 15)
        await ps.aclose()
        await redis.aclose()


async def test_shutdown_stops_adapters_and_drains_the_queue(
    sql: Callable[..., Any], make_worker: Callable[..., Worker]
) -> None:
    class Burst:
        kind = "simulator"

        async def run(self, ctx: AdapterContext) -> None:
            for i in range(50):
                ctx.emit([track(str(i))])
            await asyncio.Event().wait()

    sid = await add_source(sql)
    await sql("UPDATE data_sources SET enabled = true WHERE id = :id", id=sid)
    worker = make_worker({"simulator": Burst})
    stop = asyncio.Event()
    running = asyncio.create_task(worker.run(stop))
    await until(lambda: worker.supervisor.running == {sid})
    stop.set()
    await asyncio.wait_for(running, 15)
    assert worker.supervisor.running == set()
    assert worker.queue.qsize() == 0
    assert worker.consumed == 50


@pytest.mark.parametrize("feature_simulator", [True, False])
async def test_enabled_simulator_source_feeds_the_queue_only_with_the_feature_on(
    sql: Callable[..., Any], make_worker: Callable[..., Worker], feature_simulator: bool
) -> None:
    sid = await add_source(sql)
    config = {"mode": "synthetic", "tracks": 50, "seed": 1, "tick_hz": 10}
    await sql(
        "UPDATE data_sources SET enabled = true, config = CAST(:c AS jsonb) WHERE id = :id",
        c=json.dumps(config), id=sid,
    )  # fmt: skip
    worker = make_worker(None, feature_simulator=feature_simulator)
    stop = asyncio.Event()
    running = asyncio.create_task(worker.run(stop))
    try:
        if feature_simulator:
            await until(lambda: worker.consumed >= 150)  # 3+ ticks of 50 tracks, one batch each
        else:
            await until(lambda: worker.heartbeat.exists())
            await asyncio.sleep(0.3)
            assert worker.supervisor.running == set() and worker.consumed == 0
    finally:
        stop.set()
        await asyncio.wait_for(running, 15)


async def test_alert_purge_runs_once_per_day_across_two_workers(
    sql: Callable[..., Any], make_worker: Callable[..., Worker], redis_url: str
) -> None:
    await Redis.from_url(redis_url).flushdb()
    await sql(
        "INSERT INTO alerts (rule_type, severity, reason, geom, opened_at, status, resolved_at)"
        " VALUES ('entry_exit', 'info', 'old', ST_GeogFromText('POINT(100 10)'),"
        " now() - interval '3 years', 'resolved', now() - interval '400 days')"
    )
    a, b = make_worker({}), make_worker({})
    today = datetime.now(UTC).date()
    try:
        results = await asyncio.gather(a.purge_once(today), b.purge_once(today))
        assert sorted(results, key=str) == [1, None]  # one ran (1 row), the other skipped
        assert await a.purge_once(today) is None  # same day: guarded
        assert await a.purge_once(date(2099, 1, 1)) == 0  # next day runs again
    finally:
        await a.aclose()
        await b.aclose()


async def test_disable_source_switches_off_audits_as_system_and_publishes(
    sql: Callable[..., Any], make_worker: Callable[..., Worker], redis_url: str
) -> None:
    sid = await add_source(sql, "opensky")
    await sql("UPDATE data_sources SET enabled = true WHERE id = :id", id=sid)
    worker = make_worker(None)
    src = next(s for s in await worker.load_sources() if s.id == sid)
    redis = Redis.from_url(redis_url, decode_responses=True)
    ps = redis.pubsub()
    await ps.subscribe("config.changed")
    off_key = deadline_key(sid, "off_at:2")
    assert await worker.deadlines.set(off_key, time.time() + 60, nx=True) == pytest.approx(
        await worker.deadlines.set(off_key, time.time() + 999, nx=True)
    )  # a restarted adapter keeps the first deadline
    await worker.deadlines.set(deadline_key(sid, "next_poll_at"), time.time() + 30)
    try:
        await worker.disable_source(src, "auto_off")
        assert await worker.deadlines.get(off_key) is None  # re-enable: fresh countdown
        assert await worker.deadlines.get(deadline_key(sid, "next_poll_at")) is not None
        await worker.disable_source(src, "auto_off")  # a retry after a lost publish: no 2nd row
        msg = None
        while msg is None or msg["type"] != "message":
            msg = await ps.get_message(timeout=10)
        assert json.loads(msg["data"]) == {
            "entity": "data_source",
            "id": str(sid),
            "action": "updated",
        }
        assert (await sql("SELECT enabled FROM data_sources WHERE id = :id", id=sid))[0][0] is False
        rows = await sql(
            "SELECT user_id, action, entity, before, after FROM audit_log WHERE entity_id = :id",
            id=str(sid),
        )  # fmt: skip
        assert rows == [
            (None, "source.auto_off", "data_source", {"enabled": True}, {"enabled": False})
        ]
        assert "opensky" in worker.supervisor._registry and "adsb_v2" in worker.supervisor._registry
    finally:
        await ps.aclose()
        await redis.aclose()
        await worker.aclose()
