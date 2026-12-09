"""Alerts API (T-208, SPEC §6.2, FR-5): list for viewers, ack/resolve for dispatchers, audited.

Real PostGIS + Redis via testcontainers (fixtures shared with test_auth). Needs Docker.
"""

import asyncio
import json
import uuid
from datetime import datetime
from typing import Any

import pytest
from redis.asyncio import Redis
from redis.exceptions import ConnectionError as RedisConnectionError
from test_auth import pg_url, redis_server, redis_url, settings
from test_config import SignIn, audit_actions, sign_in
from test_rbac import csrf
from test_sources import sql

pytestmark = pytest.mark.integration
ALERTS = "/api/v1/alerts"


async def add_alert(pg_url: str, opened_at: str = "2026-12-01T00:00:00Z", **cols: Any) -> str:
    """Setup only: an open alert as the worker writes it (owner connection)."""
    values = {
        "track_id": "vessel:567000001", "geofence_id": None, "status": "open", "dedupe_key": None,
        **cols,
    }  # fmt: skip
    rows = await sql(
        pg_url,
        "INSERT INTO alerts (geofence_id, track_id, rule_type, severity, reason, geom, opened_at,"
        " status, resolved_at, dedupe_key)"
        " VALUES (:geofence_id, :track_id, 'entry_exit', 'warning', 'Entered zone (PSV)',"
        " 'SRID=4326;POINT(101.5 10.5)', :opened_at, :status,"
        " CASE WHEN CAST(:status AS text) = 'resolved' THEN now() END, :dedupe_key) RETURNING id",
        opened_at=datetime.fromisoformat(opened_at),
        **values,
    )
    return str(rows[0][0])


async def test_viewer_lists_but_cannot_handle(sign_in: SignIn, pg_url: str) -> None:
    alert_id = await add_alert(pg_url)
    viewer = await sign_in("viewer")
    body = (await viewer.get(ALERTS, params={"status": "open"})).json()
    mine = next(a for a in body["items"] if a["id"] == alert_id)
    assert (mine["lat"], mine["lon"], mine["track_id"], mine["status"]) == (
        10.5, 101.5, "vessel:567000001", "open",
    )  # fmt: skip
    for action in ("ack", "resolve"):
        r = await viewer.post(f"{ALERTS}/{alert_id}/{action}", headers=csrf(viewer))
        assert r.status_code == 403
    assert (await (await sign_in()).get(ALERTS)).status_code == 401
    assert (await (await sign_in("nonexistent")).get(ALERTS)).status_code == 403


async def test_dispatcher_acks_then_resolves_audited(sign_in: SignIn, pg_url: str) -> None:
    alert_id = await add_alert(pg_url)
    d = await sign_in("dispatcher")
    me = (await d.get("/api/v1/auth/me")).json()["id"]
    acked = (await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))).json()
    assert (acked["status"], acked["ack_by"]) == ("acknowledged", me) and acked["ack_at"]
    again = await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))  # double click: no-op
    assert again.status_code == 200 and again.json()["ack_at"] == acked["ack_at"]
    resolved = (await d.post(f"{ALERTS}/{alert_id}/resolve", headers=csrf(d))).json()
    assert (resolved["status"], resolved["resolved_by"]) == ("resolved", me)
    r = await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))
    assert r.status_code == 409  # resolved is final
    assert (await d.post(f"{ALERTS}/{alert_id}/resolve", headers=csrf(d))).status_code == 200
    actions = await audit_actions(pg_url, alert_id)
    assert actions[:2] == ["alert_acknowledged", "alert_resolved"]
    assert "alert_acknowledged" not in actions[2:] and "alert_resolved" not in actions[2:]
    rows = await sql(
        pg_url,
        "SELECT before, after FROM audit_log WHERE entity_id = :i AND action LIKE 'alert_%'"
        " ORDER BY id",
        i=alert_id,
    )
    assert rows == [
        ({"status": "open"}, {"status": "acknowledged"}),
        ({"status": "acknowledged"}, {"status": "resolved"}),
    ]


async def test_changes_publish_alert_updated_once(
    sign_in: SignIn, pg_url: str, redis_url: str
) -> None:
    alert_id = await add_alert(pg_url)
    d = await sign_in("dispatcher")
    redis = Redis.from_url(redis_url, decode_responses=True)
    async with redis.pubsub(ignore_subscribe_messages=True) as pubsub:
        await pubsub.subscribe("alerts.updated")
        acked = (await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))).json()
        await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))  # no change: no event
        resolved = (await d.post(f"{ALERTS}/{alert_id}/resolve", headers=csrf(d))).json()
        assert (await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))).status_code == 409
        got: list[Any] = []
        async with asyncio.timeout(5):
            while len(got) < 2:
                if message := await pubsub.get_message(timeout=1):
                    got.append(json.loads(message["data"]))
        assert got == [acked, resolved]  # the AlertOut the caller got
        assert await pubsub.get_message(timeout=0.5) is None
    await redis.aclose()


async def test_redis_down_still_commits_the_change(
    sign_in: SignIn, pg_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert_id = await add_alert(pg_url)
    d = await sign_in("dispatcher")

    async def down(*_: Any) -> None:
        raise RedisConnectionError("redis down")

    monkeypatch.setattr(d.app.state.redis, "publish", down)  # type: ignore[attr-defined]
    r = await d.post(f"{ALERTS}/{alert_id}/ack", headers=csrf(d))
    assert r.status_code == 200 and r.json()["status"] == "acknowledged"
    rows = await sql(pg_url, "SELECT status FROM alerts WHERE id = :i", i=alert_id)
    assert rows == [("acknowledged",)]


async def test_open_alert_resolves_directly_and_unknown_is_404(
    sign_in: SignIn, pg_url: str
) -> None:
    alert_id = await add_alert(pg_url)
    admin = await sign_in("gis_admin")
    r = await admin.post(f"{ALERTS}/{alert_id}/resolve", headers=csrf(admin))
    assert r.json()["status"] == "resolved" and r.json()["ack_at"] is None
    missing = await admin.post(f"{ALERTS}/{uuid.uuid4()}/ack", headers=csrf(admin))
    assert missing.status_code == 404


async def test_filters_and_paging(sign_in: SignIn, pg_url: str) -> None:
    fence = (
        await sql(
            pg_url,
            "INSERT INTO geofences (name, geom, radius_nm, source, rule_type, target_mode,"
            " severity, color) VALUES ('Filter zone', 'SRID=4326;POINT(101 10)', 5, 'drawn',"
            " 'entry_exit', 'all', 'warning', '#EF4444') RETURNING id",
        )
    )[0][0]
    tag = uuid.uuid4().hex[:8]
    ids = [
        await add_alert(
            pg_url, "2030-01-01T00:00:00Z", track_id=f"vessel:{tag}", geofence_id=fence
        ),
        await add_alert(
            pg_url, "2030-01-02T00:00:00Z", track_id=f"vessel:{tag}", status="resolved"
        ),
        await add_alert(
            pg_url, "2030-01-03T00:00:00Z", track_id=f"vessel:{tag}", geofence_id=fence
        ),
    ]
    v = await sign_in("viewer")

    async def listed(**params: Any) -> list[str]:
        body = (await v.get(ALERTS, params={"from": "2030-01-01T00:00:00Z", **params})).json()
        return [a["id"] for a in body["items"]]

    assert await listed() == ids[::-1]  # newest first
    assert await listed(status="resolved") == [ids[1]]
    assert await listed(geofence_id=str(fence)) == [ids[2], ids[0]]
    assert await listed(to="2030-01-02T00:00:00Z") == [ids[0]]
    page = (await v.get(ALERTS, params={"from": "2030-01-01", "limit": 1, "offset": 1})).json()
    assert (page["total"], [a["id"] for a in page["items"]]) == (3, [ids[1]])
    named = (await v.get(ALERTS, params={"geofence_id": str(fence)})).json()["items"][0]
    assert named["geofence_name"] == "Filter zone"
    for bad in ({"status": "new"}, {"from": "yesterday"}, {"limit": 0}, {"geofence_id": "x"}):
        assert (await v.get(ALERTS, params=bad)).status_code == 422, bad


async def test_db_keeps_one_open_alert_per_dedupe_key(pg_url: str) -> None:
    key = f"g:{uuid.uuid4()}:in"
    await add_alert(pg_url, dedupe_key=key)
    with pytest.raises(Exception, match="uq_alerts_dedupe_key_open"):
        await add_alert(pg_url, dedupe_key=key)  # two open duplicates: refused
    await sql(pg_url, "UPDATE alerts SET status = 'acknowledged' WHERE dedupe_key = :k", k=key)
    await add_alert(pg_url, dedupe_key=key)  # acknowledged no longer blocks a new breach
    await add_alert(pg_url, dedupe_key=key, status="resolved")
    open_rows = await sql(
        pg_url, "SELECT count(*) FROM alerts WHERE dedupe_key = :k AND status = 'open'", k=key
    )
    assert open_rows == [(1,)]


async def test_db_keeps_one_alert_per_stay_key_whatever_its_status(pg_url: str) -> None:
    key = f"g:{uuid.uuid4()}:vessel:1:stay:1767225601000"
    await add_alert(pg_url, dedupe_key=key, status="resolved")
    with pytest.raises(Exception, match="uq_alerts_dedupe_key_stay"):
        await add_alert(pg_url, dedupe_key=key)
    await add_alert(pg_url, dedupe_key=key.replace("1767225601000", "1767225699000"))
