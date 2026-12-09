"""APP_PROFILE=local + AUTH_MODE=none (DL-01): settings guards, the local admin row, WebSocket.

Runs on SQLite + fakeredis (DL-02): no Docker.
"""

import json
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from pydantic import ValidationError
from sqlalchemy import text
from test_auth import ME, client
from test_tracks import ORIGIN, serve, ws
from vtc_api import rbac
from vtc_api.app import create_app
from vtc_api.local import make_engine

LOCAL = {"app_profile": "local", "auth_mode": "none"}


@pytest.fixture
def settings(tmp_path: Path) -> dict[str, Any]:
    return {
        "database_url": f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}",
        "redis_url": f"fakeredis://{uuid.uuid4().hex}",
    }


def test_session_is_the_default_mode() -> None:
    assert make_settings().auth_mode == "session"


def test_local_none_starts() -> None:
    s = make_settings(**LOCAL)
    assert (s.auth_mode, s.docs, s.hsts) == ("none", True, False)


def test_sqlite_and_fakeredis_refused_outside_local() -> None:
    with pytest.raises(ValidationError, match="sqlite DATABASE_URL needs APP_PROFILE local"):
        make_settings(database_url="sqlite+aiosqlite:///x.db")
    with pytest.raises(ValidationError, match="fakeredis:// REDIS_URL needs APP_PROFILE local"):
        make_settings(redis_url="fakeredis://x")


@pytest.mark.parametrize("profile", ["development", "enterprise_test", "production"])
def test_none_refused_outside_local(profile: str) -> None:
    with pytest.raises(ValidationError, match="AUTH_MODE=none needs APP_PROFILE local"):
        make_settings(app_profile=profile, auth_mode="none")


async def test_public_config_reports_auth_mode() -> None:
    app = create_app(make_settings(**LOCAL))
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://vtc.test"
    ) as c:
        body = (await c.get("/api/v1/config/public")).json()
    assert (body["profile"], body["authMode"]) == ("local", "none")


async def test_none_mode_reads_and_mutates_without_login(settings: dict[str, Any]) -> None:
    async with client(create_app(make_settings(**settings, **LOCAL))) as c:
        me = (await c.get(ME)).json()  # no cookie, no login
        assert me["roles"] == ["system_admin"] and me["display_name"] == "local"
        assert me["permissions"] == sorted(p.value for p in rbac.Permission)
        assert (await c.get("/api/v1/geofences")).status_code == 200
        # No CSRF token and no session: a mutation still works and is audited as the local user.
        r = await c.patch(f"{ME}/preferences", json={"locale": "th"})
        assert r.status_code == 200
        assert (await c.get("/api/v1/audit")).status_code == 200  # audit:view too
        again = (await c.get(ME)).json()
        assert again["id"] == me["id"] and again["locale"] == "th"  # one stable row
        # Login does not exist in this mode.
        assert (await c.post("/api/v1/auth/login", json={})).status_code == 404
    engine = make_engine(settings["database_url"])
    async with engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT a.action, u.email FROM audit_log a JOIN users u ON u.id = a.user_id"
                    " WHERE a.user_id = :u ORDER BY a.id"
                ),
                {"u": uuid.UUID(me["id"]).hex},  # SQLite keeps UUIDs as 32 hex chars
            )
        ).all()
    await engine.dispose()
    assert ("preferences_updated", "local@localhost") in [tuple(r) for r in rows]


async def test_none_mode_refuses_foreign_origin(settings: dict[str, Any]) -> None:
    async with client(create_app(make_settings(**settings, **LOCAL))) as c:
        r = await c.patch(
            f"{ME}/preferences", json={"locale": "th"}, headers={"Origin": "https://evil.test"}
        )
        assert r.status_code == 403
        r = await c.patch(f"{ME}/preferences", json={"locale": "th"}, headers={"Origin": ORIGIN})
        assert r.status_code == 200


async def test_session_mode_still_requires_login(settings: dict[str, Any]) -> None:
    async with client(create_app(make_settings(**settings, app_profile="local"))) as c:
        assert (await c.get(ME)).status_code == 401


async def test_websocket_accepts_local_user(settings: dict[str, Any]) -> None:
    async with serve({**settings, **LOCAL}) as (_, url), ws(url, None, ORIGIN) as sock:  # no cookie
        await sock.send(json.dumps({"type": "subscribe", "bbox": [99, 6, 104, 14]}))
        assert json.loads(await sock.recv())["type"] == "tracks.snapshot"


async def test_trails_ten_second_samples(settings: dict[str, Any]) -> None:
    app = create_app(make_settings(**settings, **LOCAL))
    async with client(app) as c:
        r = app.state.redis
        t0 = 1_700_000_000_000
        # fast: 72 entries 10 s apart (15 returned); slow: only two entries 5 minutes apart
        fast = [f"{t0 - i * 10_000},10.{i:05d},100.00000" for i in range(72)]
        await r.rpush("trail:vessel:111", *fast)
        await r.rpush("trail:vessel:222", f"{t0},9.00000,99.00000", f"{t0 - 300_000},9.1,99.1")
        await r.rpush("trail:vessel:333", "bad", f"{t0},8.0,98.0")
        url = "/api/v1/tracks/trails"
        ok = await c.get(url, params={"ids": "vessel:111,vessel:222,vessel:333,vessel:none"})
        assert ok.status_code == 200
        body = ok.json()["trails"]
        assert [p["ts"] for p in body["vessel:111"]] == [t0 - m * 10_000 for m in range(15)]
        assert [p["ts"] for p in body["vessel:222"]] == [t0, t0 - 300_000]
        assert body["vessel:333"] == [{"ts": t0, "lat": 8.0, "lon": 98.0}]
        assert "vessel:none" not in body
        ids500 = ",".join(f"vessel:{i}" for i in range(500))
        assert (await c.get(url, params={"ids": ids500})).status_code == 200
        for bad in ["", "ship:x", "vessel:A", "vessel:1,,vessel:2", ids500 + ",vessel:501"]:
            assert (await c.get(url, params={"ids": bad})).status_code == 422, bad
        assert (await c.get(url)).status_code == 422
