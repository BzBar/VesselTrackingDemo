"""The worker on SQLite + fakeredis (profile local, DL-02): fusion Lua, snapshot, warm start,
geofence alerts. No Docker."""

import json
import time
import uuid
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import select
from vtc_api.db.models import Alert, Asset, DataSource, Fleet, Geofence, VesselTypeRule
from vtc_api.local import init_schema
from vtc_api.tracks import parse_track
from vtc_domain.models import NormalizedTrack
from vtc_worker.app import Worker
from vtc_worker.fusion import DELTA_CHANNEL, GEO, LOWEST
from vtc_worker.local import LOCAL_EXPIRE_AFTER_S, LOCAL_STALE_AFTER_S
from vtc_worker.settings import WorkerSettings


def make_worker(tmp_path: Path, redis: str) -> Worker:
    values = {
        "database_url": f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}",
        "redis_url": redis,
        "app_profile": "local",
        "worker_metrics_port": 0,
        "worker_heartbeat_file": tmp_path / "hb",
    }
    return Worker(WorkerSettings.model_validate(values))


@pytest.fixture
async def worker(tmp_path: Path) -> Worker:
    w = make_worker(tmp_path, f"fakeredis://{uuid.uuid4().hex}")
    await init_schema(w.engine)
    return w


def track(source: str, identifier: str = "567000001", lat: float = 10.0) -> NormalizedTrack:
    return NormalizedTrack(
        source_id=source, domain="vessel", identifier=identifier, lat=lat, lon=100.0,
        ts=datetime.now(UTC), speed_kts=12.5, heading_deg=90, name="Boaty",
    )  # fmt: skip


async def test_fusion_lua_writes_state_trail_and_delta_then_snapshot_and_warm_start(
    worker: Worker, tmp_path: Path
) -> None:
    source = uuid.uuid4()
    async with worker.db() as s:  # a known source, so the snapshot keeps last_source_id
        s.add(DataSource(id=source, alias="sim", adapter_kind="simulator", domain="vessel"))
        await s.commit()
    async with worker.redis.pubsub(ignore_subscribe_messages=True) as ps:
        await ps.subscribe(DELTA_CHANNEL)
        worker.merger.merge(track(str(source)), LOWEST, time.time())
        assert await worker.store.write(worker.merger, time.time()) == 1
        delta = None
        for _ in range(50):
            if delta := await ps.get_message(timeout=0.1):
                break
    assert delta and json.loads(delta["data"])["upserts"][0]["id"] == "vessel:567000001"
    assert await worker.redis.zrange(GEO, 0, -1) == ["vessel:567000001"]
    assert (await worker.redis.hgetall("track:vessel:567000001"))["name"] == "Boaty"
    assert len(await worker.redis.lrange("trail:vessel:567000001", 0, -1)) == 1

    assert await worker.store.snapshot() == 1
    async with worker.db() as s:
        asset = (await s.scalars(select(Asset))).one()
    assert (asset.identifier, asset.name, asset.last_source_id) == ("567000001", "Boaty", source)
    assert asset.last_ts and asset.last_ts.tzinfo is not None

    fresh = make_worker(
        tmp_path, f"fakeredis://{uuid.uuid4().hex}"
    )  # Redis lost: assets restore it
    assert await fresh.store.warm_start(fresh.merger, time.time()) == 1
    assert list(fresh.merger.latest) == ["vessel:567000001"]
    assert await fresh.redis.zrange(GEO, 0, -1) == ["vessel:567000001"]
    await fresh.aclose()
    await worker.aclose()


async def test_geofence_breach_inserts_one_alert_and_dedupes(worker: Worker) -> None:
    zone = uuid.uuid4()
    async with worker.db() as s:
        s.add(
            Geofence(
                id=zone,
                name="No-go",
                geom="SRID=4326;POINT(100 10)",
                radius_nm=5,
                source="drawn",
                rule_type="exclusion_breach",
                target_mode="all",
                severity="critical",
                color="#ff0000",
            )  # fmt: skip
        )
        await s.commit()
    await worker.geofences.load()
    assert [z.id for z in worker.geofences.rules.zones] == [str(zone)]
    for _ in range(2):  # the second step must not insert a duplicate open alert
        worker.geofences.feed({"vessel:567000001": track("sim")})
        await worker.geofences.step(time.time())
    async with worker.db() as s:
        alerts = (await s.scalars(select(Alert))).all()
    assert len(alerts) == 1
    assert (alerts[0].geofence_id, alerts[0].status, alerts[0].rule_type) == (
        zone, "open", "exclusion_breach"
    )  # fmt: skip
    await worker.aclose()


async def test_fleet_and_vessel_type_rules_match_after_reload(worker: Worker) -> None:
    """DL-14: a fleet edit is picked up at the next load; only the fleet's vessel alerts."""
    fleet, vtype = uuid.uuid4(), uuid.uuid4()
    async with worker.db() as s:
        s.add(Fleet(id=fleet, name="Mine", mmsis=[]))
        s.add(VesselTypeRule(id=vtype, name="Tankers", ranges=[[80, 89]]))
        for mode, value in (("by_group", fleet), ("by_type", vtype)):
            s.add(
                Geofence(
                    name=mode,
                    geom="SRID=4326;POINT(100 10)",
                    radius_nm=5,
                    source="drawn",
                    rule_type="exclusion_breach",
                    target_mode=mode,
                    target_values=[str(value)],
                    severity="critical",
                    color="#ff0000",
                )  # fmt: skip
            )
        await s.commit()
    await worker.geofences.load()
    tracks = {
        f"vessel:56700000{n}": track("sim", f"56700000{n}").model_copy(update={"vessel_type": vt})
        for n, vt in ((1, 80), (2, 70))
    }
    async with worker.db() as s:  # fleet edit after the first load
        (await s.get(Fleet, fleet)).mmsis = ["567000001"]  # type: ignore[union-attr]
        await s.commit()
    await worker.geofences.load()
    worker.geofences.feed(tracks)
    await worker.geofences.step(time.time())
    async with worker.db() as s:
        rows = (await s.scalars(select(Alert).order_by(Alert.asset_id))).all()
    assert len(rows) == 2  # vessel 1: fleet and type rule; vessel 2 matches neither
    assert {a.asset_id for a in rows} == {rows[0].asset_id}
    await worker.aclose()


def test_local_egress_adds_the_users_own_hosts_to_the_defaults(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DL-05: EGRESS_ALLOWLIST_EXTRA (e.g. in .env.local) extends, never replaces, the defaults."""
    import os

    from vtc_worker import local

    monkeypatch.setattr(os, "environ", {"VTC_DATA_DIR": str(tmp_path)})
    local.apply_env({"EGRESS_ALLOWLIST_EXTRA": "sims.corp.example,*.corp.example"})
    hosts = os.environ["EGRESS_ALLOWLIST"].split(",")
    assert {"login.microsoftonline.com", "stream.aisstream.io", "sims.corp.example"} <= set(hosts)
    assert "api.open-meteo.com" in hosts


def test_local_allows_many_tabs_on_the_one_shared_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """No login: all tabs share session "local"; the default cap of 5 sockets starved new tabs."""
    import os

    from vtc_worker import local

    monkeypatch.setattr(os, "environ", {"VTC_DATA_DIR": str(tmp_path)})
    local.apply_env({})
    assert int(os.environ["WS_MAX_SOCKETS_PER_SESSION"]) >= 50


async def test_old_data_flag_reaches_the_redis_hash_the_delta_and_the_tracks_model(
    worker: Worker,
) -> None:
    old = track("s", "567000002").model_copy(update={"old_data": True})
    for t in (old, track("s", "567000003")):
        worker.merger.merge(t, LOWEST, time.time())
    await worker.store.write(worker.merger, time.time())
    flags = {}
    for ident in ("567000002", "567000003"):
        raw = await worker.redis.hgetall(f"track:vessel:{ident}")
        parsed = parse_track({str(k): v for k, v in raw.items()})
        assert parsed
        flags[ident] = parsed.old_data
    assert flags == {"567000002": True, "567000003": False}
    await worker.aclose()


def test_local_worker_timing_ghosts_after_15_min_and_drops_after_30() -> None:
    assert (LOCAL_STALE_AFTER_S, LOCAL_EXPIRE_AFTER_S) == (900, 1800)
