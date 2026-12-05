"""POST /sources/{id}/test (T-108, gap G5): stored Fernet secret used server-side only.

Real PostGIS + Redis via testcontainers; upstream via a mock transport behind safe_fetch.
"""

import json
import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from cryptography.fernet import Fernet
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from structlog.testing import capture_logs
from test_auth import (  # pytest fixtures: see per-file-ignores
    client,
    error,
    login,
    pg_url,
    redis_server,
    redis_url,
    settings,
)
from test_gis import Upstream, install, serve
from test_rbac import add_user, csrf
from vtc_api.app import create_app

pytestmark = pytest.mark.integration
KEY = Fernet.generate_key().decode()
SECRET = "src-s3cret-7a6b5c"
FEED = "opensky-network.org"
OPENSKY = {
    "time": 1,
    "states": [
        ["8851c4", "THA123  ", "Thailand", 0, 0, 100.5, 13.7, 1000, False, 100, 90],
        ["8851c5", None, "Thailand", 0, 0, None, None, 0, False, 0, 0],
    ],
}


async def sql(pg_url: str, statement: str, **params: Any) -> list[Any]:
    engine = create_async_engine(pg_url)
    try:
        async with engine.begin() as conn:
            result = await conn.execute(text(statement), params)
            return [tuple(r) for r in result.all()] if result.returns_rows else []
    finally:
        await engine.dispose()


async def add_source(pg_url: str, secret: bytes | None = None, **cols: Any) -> str:
    values = {
        "alias": f"src-{uuid.uuid4().hex[:8]}",
        "adapter_kind": "opensky",
        "domain": "helicopter",
        "endpoint_url": f"https://{FEED}/api/states/all",
        **cols,
    }
    names = ", ".join([*values, "secret_enc"])
    params = ", ".join(f":{k}" for k in [*values, "secret_enc"])
    insert = f"INSERT INTO data_sources ({names}) VALUES ({params}) RETURNING id"
    return str((await sql(pg_url, insert, **values, secret_enc=secret))[0][0])


def sealed(secret: str = SECRET, key: str = KEY) -> bytes:
    return Fernet(key).encrypt(secret.encode())


def internet(c: Any, up: Upstream, egress: str = FEED) -> None:
    install(c.app, up, internal="", egress=egress, ip="93.184.216.34")


@pytest.fixture
async def admin(settings: dict[str, Any], pg_url: str) -> AsyncIterator[httpx.AsyncClient]:
    async with client(create_app(make_settings(**settings, secrets_key=KEY))) as c:
        await login(c, await add_user(pg_url, "system_admin"))
        yield c


async def run(c: httpx.AsyncClient, source_id: str) -> httpx.Response:
    return await c.post(f"/api/v1/sources/{source_id}/test", headers=csrf(c))


async def audit_rows(pg_url: str, source_id: str) -> list[Any]:
    select = "SELECT action, after FROM audit_log WHERE entity_id = :i ORDER BY id"
    return await sql(pg_url, select, i=source_id)


async def test_decrypts_secret_server_side_and_never_returns_it(
    admin: httpx.AsyncClient, pg_url: str
) -> None:
    sid = await add_source(pg_url, sealed())
    up = serve(OPENSKY)
    internet(admin, up)
    with capture_logs() as logs:
        r = await run(admin, sid)
    assert r.status_code == 200
    body = r.json()
    assert (body["ok"], body["adapterType"], body["count"]) == (True, "opensky", 1)
    [track] = body["sample"]
    assert (track["identifier"], track["callsign"], track["lat"]) == ("8851c4", "THA123", 13.7)
    assert track["source_id"] == sid
    [sent] = up.seen
    assert sent.headers["Authorization"] == f"Bearer {SECRET}"
    assert SECRET not in r.text and "Authorization" not in r.text
    assert SECRET not in repr(logs)
    [(action, after)] = await audit_rows(pg_url, sid)
    assert (action, after) == ("source.test", {"ok": True, "count": 1})
    assert SECRET not in json.dumps(after)


@pytest.mark.parametrize(
    ("payload", "kind", "count"),
    [
        ({"ac": [{"hex": "abc", "lat": 9.1, "lon": 101.2, "flight": "HEL1"}]}, "adsb_v2", 1),
        ([{"mmsi": "567000001", "lat": 9.0, "lon": 101.0}] * 50, "custom_json", 40),
        ({"stations": [{"lat": 1, "lon": 2, "wave_height": 1}]}, "custom_json", 0),
    ],
    ids=["adsb-v2", "generic-capped", "metocean"],
)
async def test_payload_shapes_are_normalised(
    admin: httpx.AsyncClient, pg_url: str, payload: Any, kind: str, count: int
) -> None:
    sid = await add_source(pg_url, adapter_kind="custom_json", domain="vessel")
    up = serve(payload)
    internet(admin, up)
    body = (await run(admin, sid)).json()
    assert (body["adapterType"], body["count"]) == (kind, count)
    assert len(body["sample"]) == min(count, 3)
    assert "Authorization" not in up.seen[0].headers  # no stored secret


async def test_bearer_prefix_kept_and_default_opensky_url(
    admin: httpx.AsyncClient, pg_url: str
) -> None:
    sid = await add_source(pg_url, sealed("Bearer " + SECRET), endpoint_url=None)
    up = serve(OPENSKY)
    internet(admin, up)
    assert (await run(admin, sid)).status_code == 200
    [sent] = up.seen
    assert sent.headers["Authorization"] == f"Bearer {SECRET}"
    assert sent.url.path == "/api/states/all" and sent.url.params["lamin"] == "5.5"


@pytest.mark.parametrize(
    ("endpoint", "code"),
    [(f"http://{FEED}/api/states/all", "https_required"), ("https://[::1/x", "invalid_url")],
)
async def test_secret_never_sent_in_clear_or_to_bad_url(
    admin: httpx.AsyncClient, pg_url: str, endpoint: str, code: str
) -> None:
    sid = await add_source(pg_url, sealed(), endpoint_url=endpoint)
    up = serve(OPENSKY)
    internet(admin, up)
    assert error(await run(admin, sid))[:2] == (422, code)
    assert up.seen == []
    assert (await audit_rows(pg_url, sid)) == [("source.test", {"ok": False, "code": code})]


async def test_missing_endpoint_is_422(admin: httpx.AsyncClient, pg_url: str) -> None:
    sid = await add_source(pg_url, adapter_kind="custom_json", endpoint_url=None)
    assert error(await run(admin, sid))[:2] == (422, "no_endpoint")


async def test_unknown_source_is_404(admin: httpx.AsyncClient) -> None:
    assert (await run(admin, str(uuid.uuid4()))).status_code == 404


async def test_secret_under_another_key_fails_closed(admin: httpx.AsyncClient, pg_url: str) -> None:
    sid = await add_source(pg_url, sealed(key=Fernet.generate_key().decode()))
    up = serve(OPENSKY)
    internet(admin, up)
    r = await run(admin, sid)
    assert error(r)[:2] == (500, "secret_unreadable")
    assert up.seen == []
    assert (await audit_rows(pg_url, sid))[0][1] == {"ok": False, "code": "secret_unreadable"}


@pytest.mark.parametrize(
    ("egress", "upstream", "status", "code"),
    [
        ("", serve(OPENSKY), 422, "host_not_allowed"),
        (FEED, serve(b"nope"), 502, "bad_upstream_response"),
        (FEED, serve(b"{}", status=401), 502, "upstream_status"),
    ],
)
async def test_upstream_failures_are_typed_and_audited(
    admin: httpx.AsyncClient,
    pg_url: str,
    egress: str,
    upstream: Upstream,
    status: int,
    code: str,
) -> None:
    sid = await add_source(pg_url, sealed())
    internet(admin, upstream, egress=egress)
    r = await run(admin, sid)
    assert error(r)[:2] == (status, code)
    assert FEED not in r.text and SECRET not in r.text
    assert (await audit_rows(pg_url, sid)) == [("source.test", {"ok": False, "code": code})]


@pytest.mark.parametrize(("roles", "status"), [((), 401), (("gis_admin",), 403)])
async def test_needs_data_sources_permission(
    settings: dict[str, Any], pg_url: str, roles: tuple[str, ...], status: int
) -> None:
    sid = await add_source(pg_url, sealed())
    async with client(create_app(make_settings(**settings, secrets_key=KEY))) as c:
        if roles:
            await login(c, await add_user(pg_url, *roles))
        else:
            await c.get("/api/v1/auth/csrf")
        up = serve(OPENSKY)
        internet(c, up)
        assert (await run(c, sid)).status_code == status
        assert up.seen == []


# --- CRUD (T-109) ---

SOURCES = "/api/v1/sources"


def source(**over: Any) -> dict[str, Any]:
    return {
        "alias": f"feed-{uuid.uuid4().hex[:8]}",
        "adapter_kind": "opensky",
        "domain": "helicopter",
        "endpoint_url": f"https://{FEED}/api/states/all",
        **over,
    }


async def stored_secret(pg_url: str, source_id: str) -> bytes | None:
    [(enc,)] = await sql(pg_url, "SELECT secret_enc FROM data_sources WHERE id = :i", i=source_id)
    return None if enc is None else Fernet(KEY).decrypt(enc)


async def test_free_feeds_carry_provider_attribution(admin: httpx.AsyncClient) -> None:
    got = {}
    for kind in ("opensky", "adsb_v2", "custom_json"):
        r = await admin.post(SOURCES, json=source(adapter_kind=kind), headers=csrf(admin))
        assert r.status_code == 201, r.text
        got[kind] = r.json()["attribution"]
        await admin.delete(f"{SOURCES}/{r.json()['id']}", headers=csrf(admin))
    assert got == {
        "opensky": {"text": "The OpenSky Network", "url": "https://opensky-network.org"},
        "adsb_v2": {"text": "ADSB.lol (ODbL 1.0)", "url": "https://adsb.lol"},
        "custom_json": None,
    }


@pytest.mark.parametrize(("kind", "floor"), [("opensky", 10), ("adsb_v2", 5)])
async def test_free_feed_poll_interval_below_the_provider_floor_is_refused(
    admin: httpx.AsyncClient, kind: str, floor: int
) -> None:
    body = source(adapter_kind=kind, poll_interval_s=floor - 1)
    r = await admin.post(SOURCES, json=body, headers=csrf(admin))
    assert r.status_code == 422 and f">= {floor}" in r.text
    r = await admin.post(SOURCES, json={**body, "poll_interval_s": floor}, headers=csrf(admin))
    assert r.status_code == 201, r.text
    await admin.delete(f"{SOURCES}/{r.json()['id']}", headers=csrf(admin))


async def test_secret_is_write_only(admin: httpx.AsyncClient, pg_url: str, redis_url: str) -> None:
    from test_config import published

    async with published(redis_url) as messages:
        with capture_logs() as logs:
            r = await admin.post(SOURCES, json=source(secret=SECRET), headers=csrf(admin))
            assert r.status_code == 201, r.text
            sid = r.json()["id"]
            assert r.json()["has_secret"] is True
            body = source(alias="renamed", enabled=True)  # no `secret`: keep it
            r2 = await admin.put(f"{SOURCES}/{sid}", json=body, headers=csrf(admin))
            listed = await admin.get(SOURCES, params={"limit": 200})
            got = await admin.get(f"{SOURCES}/{sid}")
            toggled = await admin.post(f"{SOURCES}/{sid}/toggle", headers=csrf(admin))
    assert (r2.json()["alias"], r2.json()["has_secret"], r2.json()["enabled"]) == (
        "renamed",
        True,
        True,
    )
    assert toggled.json()["enabled"] is False
    assert await stored_secret(pg_url, sid) == SECRET.encode()
    audit_json = json.dumps(await audit_rows(pg_url, sid))
    for text_ in (r.text, r2.text, listed.text, got.text, toggled.text, repr(logs), audit_json):
        assert SECRET not in text_
    assert SECRET not in json.dumps(messages)
    assert [a for a, _ in await audit_rows(pg_url, sid)] == [
        "source_created",
        *["source_updated"] * 2,
    ]
    assert [m["action"] for m in messages] == ["created", "updated", "updated"]
    # null clears; a new value replaces.
    r = await admin.put(f"{SOURCES}/{sid}", json=source(secret=None), headers=csrf(admin))
    assert r.json()["has_secret"] is False and await stored_secret(pg_url, sid) is None
    await admin.put(f"{SOURCES}/{sid}", json=source(secret="new-one"), headers=csrf(admin))
    assert await stored_secret(pg_url, sid) == b"new-one"
    assert (await admin.delete(f"{SOURCES}/{sid}", headers=csrf(admin))).status_code == 204
    assert (await admin.get(f"{SOURCES}/{sid}")).status_code == 404
    assert (await audit_rows(pg_url, sid))[-1][0] == "source_deleted"


async def test_api_created_secret_is_used_by_source_test(admin: httpx.AsyncClient) -> None:
    r = await admin.post(SOURCES, json=source(secret=SECRET), headers=csrf(admin))
    up = serve(OPENSKY)
    internet(admin, up)
    assert (await run(admin, r.json()["id"])).status_code == 200
    assert up.seen[0].headers["Authorization"] == f"Bearer {SECRET}"


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({"endpoint_url": f"http://{FEED}/x", "secret": SECRET}, "needs https"),
        ({"endpoint_url": f"https://u:p@{FEED}/x"}, "no credentials"),
        ({"endpoint_url": "ftp://feed.test/x"}, "http(s)"),
        ({"endpoint_url": f"https://{FEED}/x?api_key=abc"}, "not the URL"),
        ({"config": {"headers": {"X-Api-Key": "abc"}}}, "credentials"),
        ({"adapter_kind": "nope"}, "adapter_kind"),
        ({"poll_interval_s": 0}, "poll_interval_s"),
    ],
)
async def test_source_validation(
    admin: httpx.AsyncClient, over: dict[str, Any], message: str
) -> None:
    r = await admin.post(SOURCES, json=source(**over), headers=csrf(admin))
    assert r.status_code == 422 and message in r.text, r.text
    assert SECRET not in r.text


async def test_rollback_publishes_nothing(
    admin: httpx.AsyncClient, pg_url: str, redis_url: str
) -> None:
    from test_config import published

    body = source()
    assert (await admin.post(SOURCES, json=body, headers=csrf(admin))).status_code == 201
    async with published(redis_url) as messages:
        r = await admin.post(SOURCES, json=body, headers=csrf(admin))  # duplicate alias
    assert r.status_code == 409
    assert messages == []


@pytest.mark.parametrize("role", ["gis_admin", "dispatcher"])
async def test_source_crud_needs_system_admin(
    settings: dict[str, Any], pg_url: str, role: str
) -> None:
    sid = await add_source(pg_url)
    async with client(create_app(make_settings(**settings, secrets_key=KEY))) as c:
        await login(c, await add_user(pg_url, role))
        assert (await c.get(SOURCES)).status_code == 403
        assert (await c.post(SOURCES, json=source(), headers=csrf(c))).status_code == 403
        assert (await c.put(f"{SOURCES}/{sid}", json=source(), headers=csrf(c))).status_code == 403
        assert (await c.post(f"{SOURCES}/{sid}/toggle", headers=csrf(c))).status_code == 403
        assert (await c.delete(f"{SOURCES}/{sid}", headers=csrf(c))).status_code == 403
