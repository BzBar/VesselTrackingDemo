"""RBAC matrix, deny-by-default access and CSRF, DB-resolved roles, user management (T-104).

Real PostGIS + Redis via testcontainers (fixtures shared with test_auth). Needs Docker.
"""

import uuid
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from fastapi import Depends, FastAPI, WebSocket
from fastapi.routing import APIRoute, iter_route_contexts
from redis import Redis
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from test_auth import (  # pytest fixtures: see per-file-ignores
    PASSWORD,
    c,
    client,
    email,
    error,
    login,
    pg_url,
    redis_server,
    redis_url,
    settings,
)
from vtc_api import auth, rbac
from vtc_api.app import create_app
from vtc_api.passwords import hasher
from vtc_api.rbac import Permission, require

pytestmark = pytest.mark.integration
USERS, ME = "/api/v1/users", "/api/v1/auth/me"

# SPEC §5.7 table, written out independently of rbac.ROLE_PERMISSIONS.
MATRIX = {
    "map:view": {"viewer", "dispatcher", "gis_admin", "system_admin"},
    "alerts:view": {"viewer", "dispatcher", "gis_admin", "system_admin"},
    "alerts:handle": {"dispatcher", "gis_admin", "system_admin"},
    "bookmarks:personal": {"viewer", "dispatcher", "gis_admin", "system_admin"},
    "bookmarks:shared": {"gis_admin", "system_admin"},
    "geofences:manage": {"gis_admin", "system_admin"},
    "gis:manage": {"gis_admin", "system_admin"},
    "data_sources:manage": {"system_admin"},
    "users:manage": {"system_admin"},
    "audit:view": {"system_admin"},
}


async def add_user(pg_url: str, *roles: str) -> str:
    """Setup only: a local user with the given roles, inserted directly."""
    address = f"u-{uuid.uuid4().hex[:8]}@vtc.test"
    engine = create_async_engine(pg_url)
    async with engine.begin() as conn:
        uid = (
            await conn.execute(
                text(
                    "INSERT INTO users (email, display_name, password_hash)"
                    " VALUES (:e, 'U', :h) RETURNING id"
                ),
                {"e": address, "h": hasher.hash(PASSWORD)},
            )
        ).scalar()
        for role in roles:
            await conn.execute(
                text("INSERT INTO user_roles SELECT :u, id FROM roles WHERE key = :r"),
                {"u": uid, "r": role},
            )
    await engine.dispose()
    return address


def csrf(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": c.cookies["vtc_csrf"]}


def test_every_api_route_declares_access() -> None:
    app = create_app(make_settings(), probes={})
    declared = {
        (m, r.path): rbac.access(r)
        for r in iter_route_contexts(app.routes)
        if isinstance(r.original_route, APIRoute) and (r.path or "").startswith("/api/v1")
        for m in r.methods or ()
    }
    assert declared == {
        ("GET", "/api/v1/config/public"): "public",
        ("GET", "/api/v1/auth/csrf"): "public",
        ("POST", "/api/v1/auth/login"): "public",
        ("POST", "/api/v1/auth/logout"): "authenticated",
        ("GET", "/api/v1/auth/me"): "authenticated",
        ("PATCH", "/api/v1/auth/me/preferences"): "authenticated",
        ("GET", USERS): "users:manage",
        ("POST", USERS): "users:manage",
        ("PATCH", USERS + "/{user_id}"): "users:manage",
        ("PUT", USERS + "/{user_id}/roles"): "users:manage",
        ("POST", USERS + "/{user_id}/erase"): "users:manage",
        ("GET", "/api/v1/audit"): "audit:view",
        ("GET", "/api/v1/audit/export.csv"): "audit:view",
        ("GET", "/api/v1/weather/wind"): "map:view",
        ("GET", "/api/v1/weather/marine"): "map:view",
        ("GET", "/api/v1/weather/radar"): "map:view",
        ("POST", "/api/v1/gis/arcgis/probe"): "gis:manage",
        ("GET", "/api/v1/gis/arcgis/feature"): "gis:manage",
        ("POST", "/api/v1/sources/{source_id}/test"): "data_sources:manage",
        **crud("/api/v1/sources", "{source_id}", "data_sources:manage", "data_sources:manage"),
        ("POST", "/api/v1/sources/{source_id}/toggle"): "data_sources:manage",
        **crud("/api/v1/geofences", "{geofence_id}", "map:view", "geofences:manage"),
        ("POST", "/api/v1/geofences/import/shapefile"): "geofences:manage",
        **crud("/api/v1/bookmarks", "{bookmark_id}", "bookmarks:personal", "bookmarks:personal"),
        **crud("/api/v1/gis/layers", "{layer_id}", "map:view", "gis:manage"),
        ("GET", "/api/v1/gis/layers/{layer_id}/features"): "map:view",
        **crud("/api/v1/basemaps", "{basemap_id}", "map:view", "gis:manage"),
        ("GET", "/api/v1/vessel-types"): "map:view",
        ("POST", "/api/v1/vessel-types"): "gis:manage",
        ("POST", "/api/v1/vessel-types/reset"): "gis:manage",
        ("PUT", "/api/v1/vessel-types/{code}"): "gis:manage",
        ("DELETE", "/api/v1/vessel-types/{code}"): "gis:manage",
        ("GET", "/api/v1/tracks"): "map:view",
        ("GET", "/api/v1/tracks/{track_id}"): "map:view",
        ("GET", "/api/v1/alerts"): "alerts:view",
        ("POST", "/api/v1/alerts/{alert_id}/ack"): "alerts:handle",
        ("POST", "/api/v1/alerts/{alert_id}/resolve"): "alerts:handle",
    }


def crud(path: str, item: str, read: str, write: str) -> dict[tuple[str, str], str]:
    one = f"{path}/{item}"
    return {
        ("GET", path): read,
        ("GET", one): read,
        ("POST", path): write,
        ("PUT", one): write,
        ("DELETE", one): write,
    }


async def test_unmarked_route_refuses_to_start() -> None:
    app = create_app(make_settings(), probes={})

    @app.get("/api/v1/forgot")
    async def forgot() -> None: ...

    with pytest.raises(RuntimeError, match="/api/v1/forgot"):
        async with client(app):
            pass


async def test_unmarked_websocket_refuses_to_start() -> None:
    app = create_app(make_settings(), probes={})

    @app.websocket("/api/v1/ws")
    async def ws(socket: WebSocket) -> None: ...

    with pytest.raises(RuntimeError, match=r"\['WS'\] /api/v1/ws"):
        async with client(app):
            pass


async def test_marked_websocket_starts() -> None:
    app = create_app(make_settings(), probes={})

    @app.websocket("/api/v1/ws", dependencies=[Depends(auth.public)])
    async def ws(socket: WebSocket) -> None: ...

    async with client(app):
        pass


@pytest.mark.parametrize("path", ["/api/v1/static", "/api"])
async def test_mount_under_api_refuses_to_start(path: str) -> None:
    app = create_app(make_settings(), probes={})
    app.mount(path, FastAPI())
    with pytest.raises(RuntimeError, match="Mount"):
        async with client(app):
            pass


async def test_csrf_checked_on_new_route_without_auth(
    settings: dict[str, Any],
    email: str,
) -> None:
    app = create_app(make_settings(**settings))

    @app.post("/api/v1/dummy", status_code=204, dependencies=[Depends(auth.public)])
    async def dummy() -> None: ...

    async with client(app) as c:
        assert error(await c.post("/api/v1/dummy"))[:2] == (403, "forbidden")
        pre = (await c.get("/api/v1/auth/csrf")).json()["csrf_token"]
        assert (await c.post("/api/v1/dummy", headers={"X-CSRF-Token": pre})).status_code == 204
        await login(c, email)
        # With a session the token must be the session-bound one, not any matching pair.
        c.cookies.set("vtc_csrf", pre, domain="vtc.test")
        assert (await c.post("/api/v1/dummy", headers={"X-CSRF-Token": pre})).status_code == 403


def matrix_app(settings: dict[str, Any]) -> FastAPI:
    app = create_app(make_settings(**settings))
    for p in Permission:
        app.add_api_route(f"/api/v1/_t/{p}", lambda: None, dependencies=[Depends(require(p))])
    return app


@pytest.mark.parametrize("role", ["viewer", "dispatcher", "gis_admin", "system_admin"])
async def test_permission_matrix(settings: dict[str, Any], pg_url: str, role: str) -> None:
    async with client(matrix_app(settings)) as c:
        await login(c, await add_user(pg_url, role))
        got = {p: (await c.get(f"/api/v1/_t/{p}")).status_code for p in MATRIX}
    assert got == {p: 200 if role in roles else 403 for p, roles in MATRIX.items()}
    assert set(MATRIX) == {p.value for p in Permission}


async def test_no_session_is_401_wrong_role_is_403(c: httpx.AsyncClient, pg_url: str) -> None:
    assert error(await c.get(USERS))[:2] == (401, "unauthorized")
    await login(c, await add_user(pg_url, "viewer"))
    assert error(await c.get(USERS)) == (403, "forbidden", "Forbidden")
    assert (await c.get(ME)).status_code == 200


async def test_user_without_roles_gets_403(c: httpx.AsyncClient, pg_url: str) -> None:
    await login(c, await add_user(pg_url))
    assert (await c.get(USERS)).status_code == 403


async def test_role_removed_mid_session_applies_next_request(
    settings: dict[str, Any],
    email: str,
    pg_url: str,
) -> None:
    app = create_app(make_settings(**settings))
    async with client(app) as admin, client(app) as other:
        await login(admin, email)
        r = await login(other, await add_user(pg_url, "system_admin"))
        assert (await other.get(USERS)).status_code == 200
        put = await admin.put(
            f"{USERS}/{r.json()['id']}/roles", json={"roles": ["viewer"]}, headers=csrf(admin)
        )
        assert put.json()["roles"] == ["viewer"]
        assert (await other.get(USERS)).status_code == 403
        assert (await other.get(ME)).json()["roles"] == ["viewer"]


async def test_disable_kills_sessions(
    settings: dict[str, Any],
    email: str,
    pg_url: str,
    redis_url: str,
) -> None:
    app = create_app(make_settings(**settings))
    async with client(app) as admin, client(app) as other:
        await login(admin, email)
        r = await login(other, await add_user(pg_url, "viewer"))
        key = auth.session_key(other.cookies["vtc_session"])
        patch = await admin.patch(
            f"{USERS}/{r.json()['id']}", json={"status": "disabled"}, headers=csrf(admin)
        )
        assert patch.json()["status"] == "disabled"
        assert not Redis.from_url(redis_url).exists(key)
        assert (await other.get(ME)).status_code == 401
        assert (await login(other, r.json()["email"])).status_code == 401


async def test_create_list_update_user(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    new = {"email": "New.Person@vtc.test", "display_name": "New", "password": PASSWORD}
    r = await c.post(USERS, json={**new, "roles": ["dispatcher"]}, headers=csrf(c))
    assert r.status_code == 201
    body = r.json()
    assert (body["email"], body["roles"], body["status"]) == (
        "New.Person@vtc.test",
        ["dispatcher"],
        "active",
    )
    assert "password_hash" not in body and "password" not in body

    page = (await c.get(USERS, params={"limit": 1})).json()
    assert len(page["items"]) == 1 and page["total"] >= 2
    assert all("password_hash" not in u for u in page["items"])

    r = await c.patch(f"{USERS}/{body['id']}", json={"display_name": "Renamed"}, headers=csrf(c))
    assert r.json()["display_name"] == "Renamed"

    async with client(c.app) as fresh:  # type: ignore[attr-defined]
        assert (await login(fresh, "new.person@vtc.test")).json()["roles"] == ["dispatcher"]


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"password": "short"}, 422),
        ({"password": "password1234"}, 422),
        ({"email": "not-an-email"}, 422),
        ({"roles": ["root"]}, 422),
        ({"display_name": ""}, 422),
    ],
)
async def test_create_user_validation(
    c: httpx.AsyncClient,
    email: str,
    body: dict[str, Any],
    status: int,
) -> None:
    await login(c, email)
    base = {
        "email": f"v-{uuid.uuid4().hex[:6]}@vtc.test",
        "display_name": "V",
        "password": PASSWORD,
    }
    assert error(await c.post(USERS, json={**base, **body}, headers=csrf(c)))[0] == status


async def test_create_duplicate_email_409(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    body = {"email": email.upper(), "display_name": "Dup", "password": PASSWORD}
    assert error(await c.post(USERS, json=body, headers=csrf(c)))[0] == 409


async def test_unknown_user_404(c: httpx.AsyncClient, email: str) -> None:
    await login(c, email)
    missing = f"{USERS}/{uuid.uuid4()}"
    assert (await c.patch(missing, json={}, headers=csrf(c))).status_code == 404
    put = await c.put(missing + "/roles", json={"roles": []}, headers=csrf(c))
    assert put.status_code == 404


async def test_last_active_admin_is_protected(
    c: httpx.AsyncClient,
    email: str,
    pg_url: str,
) -> None:
    engine = create_async_engine(pg_url)
    async with engine.begin() as conn:  # setup: make `email` the only active admin
        q = "UPDATE users SET status = 'disabled' WHERE lower(email) <> :e"
        await conn.execute(text(q), {"e": email})
    await engine.dispose()
    me = (await login(c, email)).json()
    disable = await c.patch(f"{USERS}/{me['id']}", json={"status": "disabled"}, headers=csrf(c))
    assert error(disable) == (409, "conflict", "At least one active system_admin must remain")
    demote = await c.put(f"{USERS}/{me['id']}/roles", json={"roles": ["viewer"]}, headers=csrf(c))
    assert demote.status_code == 409
    assert (await c.get(ME)).json()["roles"] == ["system_admin"]  # nothing changed

    second = (await c.get(USERS, params={"limit": 200})).json()["items"]
    other = next(u for u in second if u["email"] != email)
    await c.patch(f"{USERS}/{other['id']}", json={"status": "active"}, headers=csrf(c))
    await c.put(f"{USERS}/{other['id']}/roles", json={"roles": ["system_admin"]}, headers=csrf(c))
    demote = await c.put(f"{USERS}/{me['id']}/roles", json={"roles": ["viewer"]}, headers=csrf(c))
    assert demote.status_code == 200  # another active admin exists now
