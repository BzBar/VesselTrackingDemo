"""Local login, Redis sessions, CSRF, throttling and the vtc-admin CLI (T-103, SPEC §5.7).

Real PostGIS + Redis via testcontainers. Needs Docker.
"""

import asyncio
import io
import uuid
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from fastapi import FastAPI
from redis import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from test_db import APP_PASSWORD, as_app
from testcontainers.community.postgres import PostgresContainer
from testcontainers.community.redis import RedisContainer
from vtc_api import auth, cli, rbac
from vtc_api.app import create_app
from vtc_api.db.__main__ import main as alembic_cli

pytestmark = pytest.mark.integration
IMAGE = "postgis/postgis:16-3.5"  # same as infra/compose/compose.yml
PASSWORD = "correct horse battery"
LOGIN, LOGOUT, ME, CSRF = (f"/api/v1/auth/{p}" for p in ("login", "logout", "me", "csrf"))
PREFS = f"{ME}/preferences"


@pytest.fixture(scope="module")
def pg_url() -> Iterator[str]:
    # postgis/postgis publishes amd64 only; arm64 hosts run it emulated.
    container = PostgresContainer(IMAGE, driver="asyncpg").with_kwargs(platform="linux/amd64")
    with container as pg, pytest.MonkeyPatch.context() as mp:
        url = pg.get_connection_url()
        mp.setenv("DATABASE_URL", url)
        mp.setenv("VTC_APP_DB_PASSWORD", APP_PASSWORD)
        alembic_cli(["upgrade", "head"])
        yield url


@pytest.fixture(scope="module")
def redis_server() -> Iterator[str]:
    with RedisContainer("redis:7-alpine") as r:
        yield f"redis://{r.get_container_host_ip()}:{r.get_exposed_port(6379)}/0"


@pytest.fixture
def redis_url(redis_server: str) -> str:
    Redis.from_url(redis_server).flushdb()
    return redis_server


@pytest.fixture
def email(pg_url: str) -> str:
    """A fresh system_admin created through the CLI code path."""
    address = f"ops-{uuid.uuid4().hex[:8]}@vtc.test"
    asyncio.run(cli.create_admin(pg_url, address, "Ops", PASSWORD))
    return address


@pytest.fixture
def settings(pg_url: str, redis_url: str) -> dict[str, Any]:
    # The app runs as the restricted runtime role, as in compose; setup SQL uses the owner.
    return {"database_url": as_app(pg_url), "redis_url": redis_url}


@pytest.fixture
async def c(settings: dict[str, Any]) -> AsyncIterator[httpx.AsyncClient]:
    async with client(create_app(make_settings(**settings))) as session:
        yield session


def client(app: FastAPI, base_url: str = "https://vtc.test") -> "LifespanClient":
    return LifespanClient(app, base_url)


class LifespanClient(httpx.AsyncClient):
    """httpx client that also runs the app lifespan (closes the DB pool and Redis)."""

    def __init__(self, app: FastAPI, base_url: str) -> None:
        super().__init__(transport=httpx.ASGITransport(app=app), base_url=base_url)
        self.app = app
        self.lifespan = app.router.lifespan_context(app)

    async def __aenter__(self) -> "LifespanClient":
        await self.lifespan.__aenter__()
        await super().__aenter__()
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await super().__aexit__(*exc)
        await self.lifespan.__aexit__(*exc)


async def login(c: httpx.AsyncClient, email: str, password: str = PASSWORD) -> httpx.Response:
    token = (await c.get(CSRF)).json()["csrf_token"]
    body = {"email": email, "password": password}
    return await c.post(LOGIN, json=body, headers={"X-CSRF-Token": token})


async def logout(c: httpx.AsyncClient) -> httpx.Response:
    return await c.post(LOGOUT, headers={"X-CSRF-Token": c.cookies["vtc_csrf"]})


def set_cookies(r: httpx.Response) -> dict[str, str]:
    return {h.split("=", 1)[0]: h for h in r.headers.get_list("set-cookie")}


def error(r: httpx.Response) -> tuple[int, str, str]:
    return r.status_code, r.json()["error"]["code"], r.json()["error"]["message"]


async def test_login_sets_session_and_me_returns_user(c: httpx.AsyncClient, email: str) -> None:
    r = await login(c, email.upper())  # email match is case-insensitive
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    assert r.json()["email"] == email
    me = await c.get(ME)
    assert me.status_code == 200
    body = me.json()
    assert (body["email"], body["display_name"], body["roles"]) == (email, "Ops", ["system_admin"])
    assert uuid.UUID(body["id"])
    # Effective permissions come from the server matrix, so the UI need not copy it.
    assert body["permissions"] == sorted(p.value for p in rbac.Permission)


async def test_login_updates_last_login_at(c: httpx.AsyncClient, email: str, pg_url: str) -> None:
    await login(c, email)

    async def last_login() -> object:
        engine = create_async_engine(pg_url)
        async with engine.connect() as conn:
            q = text("SELECT last_login_at FROM users WHERE email = :e")
            value = (await conn.execute(q, {"e": email})).scalar()
        await engine.dispose()
        return value

    assert await last_login() is not None


async def test_cookie_flags(c: httpx.AsyncClient, email: str) -> None:
    cookies = set_cookies(await login(c, email))
    session, csrf = cookies["vtc_session"].lower(), cookies["vtc_csrf"].lower()
    for flag in ("secure", "samesite=lax", "path=/"):
        assert flag in session and flag in csrf
    assert "httponly" in session
    assert "httponly" not in csrf  # the web app reads it to send X-CSRF-Token
    assert len(c.cookies["vtc_session"]) >= 22  # >= 128 bits, url-safe base64


async def test_development_over_http_drops_secure_but_production_keeps_it(
    settings: dict[str, Any], email: str
) -> None:
    async with client(create_app(make_settings(**settings)), "http://vtc.test") as dev:
        assert "secure" not in set_cookies(await login(dev, email))["vtc_session"].lower()
    prod = make_settings(app_profile="production", **settings)
    async with client(create_app(prod), "http://vtc.test") as c:
        assert "secure" in set_cookies(await c.get(CSRF))["vtc_csrf"].lower()


async def test_wrong_password_and_unknown_user_look_the_same(
    c: httpx.AsyncClient, email: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    verified: list[str] = []
    real_verify = auth.verify

    def spy(digest: str, password: str) -> bool:
        verified.append(digest)
        return real_verify(digest, password)

    monkeypatch.setattr(auth, "verify", spy)
    wrong = await login(c, email, "wrong password here")
    unknown = await login(c, "nobody@vtc.test", "wrong password here")
    assert error(wrong) == error(unknown) == (401, "unauthorized", "Invalid email or password")
    # Both paths pay for one argon2id verification (unknown users hit a dummy hash).
    assert len(verified) == 2
    assert all(d.startswith("$argon2id$") for d in verified)
    assert verified[0] != verified[1]


async def test_lockout_after_failures_survives_app_recreation(
    settings: dict[str, Any], email: str
) -> None:
    conf = make_settings(lockout_max_failures=3, lockout_minutes=10, **settings)
    async with client(create_app(conf)) as c:
        for _ in range(3):
            assert (await login(c, email, "wrong password here")).status_code == 401
        locked = await login(c, email)  # right password, still locked
    assert error(locked)[0] == 429
    assert 0 < int(locked.headers["retry-after"]) <= 600
    async with client(create_app(conf)) as fresh:  # API restart: counters live in Redis
        again = await login(fresh, email)
    assert error(again) == error(locked)


async def test_unknown_account_locks_too(settings: dict[str, Any]) -> None:
    conf = make_settings(lockout_max_failures=2, **settings)
    async with client(create_app(conf)) as c:
        codes = [
            (await login(c, "ghost@vtc.test", "wrong password here")).status_code for _ in "abc"
        ]
    assert codes == [401, 401, 429]  # no account enumeration through the lockout


async def test_ip_rate_limit_across_accounts(settings: dict[str, Any]) -> None:
    conf = make_settings(login_ip_max_failures=2, **settings)
    async with client(create_app(conf)) as c:
        for i in range(2):
            await login(c, f"user{i}@vtc.test", "wrong password here")
        r = await login(c, "user9@vtc.test", "wrong password here")
    assert r.status_code == 429
    assert int(r.headers["retry-after"]) > 0


async def test_success_resets_account_failures(settings: dict[str, Any], email: str) -> None:
    conf = make_settings(lockout_max_failures=2, **settings)
    async with client(create_app(conf)) as c:
        await login(c, email, "wrong password here")
        assert (await login(c, email)).status_code == 200
        await login(c, email, "wrong password here")
        assert (await login(c, email)).status_code == 200


async def test_logout_invalidates_session_server_side(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    stolen = c.cookies["vtc_session"]
    r = await logout(c)
    assert r.status_code == 204
    assert "vtc_session" not in c.cookies
    replay = await c.get(ME, headers={"Cookie": f"vtc_session={stolen}"})
    assert error(replay)[:2] == (401, "unauthorized")


async def test_login_rotates_session_id(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    first = c.cookies["vtc_session"]
    await login(c, email)
    second = c.cookies["vtc_session"]
    assert first != second
    c.cookies.clear()
    assert (await c.get(ME, headers={"Cookie": f"vtc_session={first}"})).status_code == 401
    assert (await c.get(ME, headers={"Cookie": f"vtc_session={second}"})).status_code == 200


@pytest.mark.parametrize(
    ("elapsed_s", "status"),
    [(29 * 60, 200), (31 * 60, 401)],  # idle timeout 30 min
)
async def test_idle_timeout(
    c: httpx.AsyncClient, email: str, monkeypatch: pytest.MonkeyPatch, elapsed_s: int, status: int
) -> None:
    start = auth.now()
    await login(c, email)
    monkeypatch.setattr(auth, "now", lambda: start + elapsed_s)
    assert (await c.get(ME)).status_code == status


async def test_absolute_timeout_despite_activity(
    c: httpx.AsyncClient, email: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    start = auth.now()
    await login(c, email)
    for minutes in range(20, 12 * 60, 20):  # active every 20 min, never idle
        monkeypatch.setattr(auth, "now", lambda m=minutes: start + m * 60)
        assert (await c.get(ME)).status_code == 200
    monkeypatch.setattr(auth, "now", lambda: start + 12 * 3600 + 1)
    assert (await c.get(ME)).status_code == 401


async def test_me_without_session_is_401(c: httpx.AsyncClient) -> None:
    r = await c.get(ME)
    assert error(r) == (401, "unauthorized", "Not authenticated")


async def test_disabled_user_loses_session(c: httpx.AsyncClient, email: str, pg_url: str) -> None:
    await login(c, email)
    engine = create_async_engine(pg_url)
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE users SET status='disabled' WHERE email=:e"), {"e": email})
    await engine.dispose()
    assert (await c.get(ME)).status_code == 401


@pytest.mark.parametrize("header", [None, "forged-token"])
async def test_csrf_required_on_state_change(
    c: httpx.AsyncClient, email: str, header: str | None
) -> None:
    await login(c, email)
    headers = {"X-CSRF-Token": header} if header else {}
    r = await c.post(LOGOUT, headers=headers)
    assert error(r) == (403, "forbidden", "CSRF token missing or invalid")
    assert (await c.get(ME)).status_code == 200  # session survived


async def test_csrf_cookie_must_match_session(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    # Cookie tossing: attacker sets both cookie and header to a value they chose.
    c.cookies.set("vtc_csrf", "attacker", domain="vtc.test")
    r = await c.post(LOGOUT, headers={"X-CSRF-Token": "attacker"})
    assert r.status_code == 403


@pytest.mark.parametrize("header", [None, "other"])
async def test_login_needs_csrf_pair(c: httpx.AsyncClient, email: str, header: str | None) -> None:
    await c.get(CSRF)
    headers = {"X-CSRF-Token": header} if header else {}
    r = await c.post(LOGIN, json={"email": email, "password": PASSWORD}, headers=headers)
    assert r.status_code == 403


async def test_csrf_endpoint_keeps_session_token(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    bound = c.cookies["vtc_csrf"]
    assert (await c.get(CSRF)).json()["csrf_token"] == bound


async def test_locale_preference_round_trip(c: httpx.AsyncClient, email: str, pg_url: str) -> None:
    assert (await login(c, email)).json()["locale"] is None  # not chosen: web falls back
    assert (await c.get(ME)).json()["locale"] is None
    r = await c.patch(PREFS, json={"locale": "en"}, headers={"X-CSRF-Token": c.cookies["vtc_csrf"]})
    assert (r.status_code, r.json()) == (200, {"locale": "en"})
    assert (await c.get(ME)).json()["locale"] == "en"
    await logout(c)
    assert (await login(c, email)).json()["locale"] == "en"  # survives a new session
    engine = create_async_engine(pg_url)
    async with engine.connect() as conn:
        q = text("SELECT action, before, after FROM audit_log WHERE action = 'preferences_updated'")
        rows = (await conn.execute(q)).all()
    await engine.dispose()
    assert ("preferences_updated", {"locale": None}, {"locale": "en"}) in rows


@pytest.mark.parametrize("body", [{"locale": "fr"}, {"locale": None}, {}, {"locale": "en", "x": 1}])
async def test_locale_preference_validated(
    c: httpx.AsyncClient, email: str, body: dict[str, Any]
) -> None:
    await login(c, email)
    r = await c.patch(PREFS, json=body, headers={"X-CSRF-Token": c.cookies["vtc_csrf"]})
    assert r.status_code == 422


async def test_locale_preference_needs_session_and_csrf(c: httpx.AsyncClient, email: str) -> None:
    assert (await c.patch(PREFS, json={"locale": "en"})).status_code in (401, 403)
    await login(c, email)
    r = await c.patch(PREFS, json={"locale": "en"})
    assert error(r) == (403, "forbidden", "CSRF token missing or invalid")
    assert (await c.get(ME)).json()["locale"] is None


def test_no_http_path_creates_users_without_an_admin() -> None:
    # The first admin comes from the CLI; HTTP user writes all need users:manage (T-104).
    app = create_app(make_settings(), probes={})
    writes = {
        r.path: rbac.access(r)
        for r in rbac.api_routes(app.routes)
        if {"POST", "PUT", "PATCH", "DELETE"} & (r.methods or set())
    }
    assert writes == {
        LOGIN: "public",
        LOGOUT: "authenticated",
        PREFS: "authenticated",  # own preferences only: no user or role change
        "/api/v1/users": "users:manage",
        "/api/v1/users/{user_id}": "users:manage",
        "/api/v1/users/{user_id}/roles": "users:manage",
        "/api/v1/users/{user_id}/erase": "users:manage",
        "/api/v1/gis/arcgis/probe": "gis:manage",
        "/api/v1/sources/{source_id}/test": "data_sources:manage",
        "/api/v1/sources": "data_sources:manage",
        "/api/v1/sources/{source_id}": "data_sources:manage",
        "/api/v1/sources/{source_id}/toggle": "data_sources:manage",
        "/api/v1/geofences": "geofences:manage",
        "/api/v1/geofences/{geofence_id}": "geofences:manage",
        "/api/v1/geofences/import/shapefile": "geofences:manage",
        "/api/v1/bookmarks": "bookmarks:personal",
        "/api/v1/bookmarks/{bookmark_id}": "bookmarks:personal",
        "/api/v1/gis/layers": "gis:manage",
        "/api/v1/gis/layers/{layer_id}": "gis:manage",
        "/api/v1/basemaps": "gis:manage",
        "/api/v1/basemaps/{basemap_id}": "gis:manage",
        "/api/v1/alerts/{alert_id}/ack": "alerts:handle",
        "/api/v1/alerts/{alert_id}/resolve": "alerts:handle",
    }


def run_cli(monkeypatch: pytest.MonkeyPatch, stdin: str, *argv: str) -> None:
    monkeypatch.setattr("sys.stdin", io.StringIO(stdin))
    cli.main(["create-admin", *argv])


async def test_cli_creates_admin_who_can_log_in(
    pg_url: str, c: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    address = f"cli-{uuid.uuid4().hex[:8]}@vtc.test"
    monkeypatch.setenv("DATABASE_URL", pg_url)
    await asyncio.to_thread(run_cli, monkeypatch, PASSWORD + "\n", "--email", address)
    r = await login(c, address)
    assert r.status_code == 200
    assert r.json()["roles"] == ["system_admin"]


@pytest.mark.parametrize(
    ("stdin", "email", "message"),
    [
        ("short\n", "weak@vtc.test", "Weak password"),
        ("password1234\n", "weak@vtc.test", "Weak password"),
        (PASSWORD + "\n", "not-an-email", "--email"),
    ],
)
def test_cli_refuses_bad_input(
    pg_url: str, monkeypatch: pytest.MonkeyPatch, stdin: str, email: str, message: str
) -> None:
    monkeypatch.setenv("DATABASE_URL", pg_url)
    with pytest.raises(SystemExit, match=message):
        run_cli(monkeypatch, stdin, "--email", email)


def test_cli_refuses_duplicate_email(
    pg_url: str, email: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("DATABASE_URL", pg_url)
    with pytest.raises(SystemExit, match="already exists"):
        run_cli(monkeypatch, PASSWORD + "\n", "--email", email.upper())


async def test_parallel_guesses_cannot_exceed_lockout(
    settings: dict[str, Any], email: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    verified: list[str] = []
    real_verify = auth.verify

    def spy(digest: str, password: str) -> bool:
        verified.append(digest)
        return real_verify(digest, password)

    monkeypatch.setattr(auth, "verify", spy)
    conf = make_settings(lockout_max_failures=3, **settings)
    async with client(create_app(conf)) as c:
        token = (await c.get(CSRF)).json()["csrf_token"]
        body = {"email": email, "password": "wrong password here"}
        guesses = [c.post(LOGIN, json=body, headers={"X-CSRF-Token": token}) for _ in range(20)]
        codes = sorted(r.status_code for r in await asyncio.gather(*guesses))
        assert codes == [401] * 3 + [429] * 17
        assert len(verified) == 3  # refused attempts never reach argon2
        assert (await login(c, email)).status_code == 429  # account ends locked


async def test_refresh_does_not_resurrect_session_deleted_mid_request(
    c: httpx.AsyncClient, email: str, redis_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    await login(c, email)
    key = auth.session_key(c.cookies["vtc_session"])
    real_now = auth.now

    def logout_elsewhere() -> float:  # runs between the session GET and its refresh
        Redis.from_url(redis_url).delete(key)
        return real_now()

    monkeypatch.setattr(auth, "now", logout_elsewhere)
    assert (await c.get(ME)).status_code == 401
    assert not Redis.from_url(redis_url).exists(key)
