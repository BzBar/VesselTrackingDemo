"""Audit log (T-105): one row per mutation, scrubbed diffs, viewer, CSV export, PDPA erasure.

Real PostGIS + Redis via testcontainers (fixtures shared with test_auth). Needs Docker.
"""

import csv
import io
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from fastapi import Depends
from sqlalchemy import Row, text
from sqlalchemy.ext.asyncio import create_async_engine
from test_auth import (  # pytest fixtures: see per-file-ignores
    PASSWORD,
    c,
    client,
    email,
    error,
    login,
    logout,
    pg_url,
    redis_server,
    redis_url,
    settings,
)
from test_rbac import add_user, csrf
from vtc_api.audit import truncate_ip
from vtc_api.audit_view import csv_cell, csv_line
from vtc_api.rbac import Permission, require

USERS, AUDIT = "/api/v1/users", "/api/v1/audit"
SECRET_WORDS = ("password", "argon2", PASSWORD)


@pytest.mark.parametrize(
    ("ip", "stored"),
    [
        ("203.0.113.77", "203.0.113.0/24"),
        ("2001:db8:abcd:12:3456::1", "2001:db8:abcd::/48"),
        ("::ffff:203.0.113.77", "203.0.113.0/24"),
        ("unknown", None),
        (None, None),
    ],
)
def test_truncate_ip(ip: str | None, stored: str | None) -> None:
    assert truncate_ip(ip) == stored


def test_csv_line_quotes_every_cell_and_round_trips() -> None:
    line = csv_line(["x;=HYPERLINK(1)", "plain", 5, None, 'a "q", b'])
    assert line == '"x;=HYPERLINK(1)","plain","5","","a ""q"", b"\r\n'  # ";" lists cannot split it
    assert next(csv.reader(io.StringIO(line))) == ["x;=HYPERLINK(1)", "plain", "5", "", 'a "q", b']


@pytest.mark.parametrize(
    ("value", "cell"),
    [
        ("=HYPERLINK(1)", "'=HYPERLINK(1)"),
        ("+1", "'+1"),
        ("-1", "'-1"),
        ("@SUM(A1)", "'@SUM(A1)"),
        ("\tx", "'\tx"),
        ("\rx", "'\rx"),
        (" =1+1", "' =1+1"),
        ("\t\n=1+1", "'\t\n=1+1"),
        ("\uff1dcmd", "'\uff1dcmd"),  # fullwidth =
        ("user_created", "user_created"),
        (None, ""),
        ({"a": 1}, '{"a": 1}'),
        (5, "5"),
    ],
)
def test_csv_cell_escapes_formula_prefixes(value: object, cell: str) -> None:
    assert csv_cell(value) == cell


async def sql(pg_url: str, statement: str, **params: Any) -> list[Row[Any]]:
    """Owner connection: setup and reading audit rows (the app has no UPDATE on audit_log)."""
    engine = create_async_engine(pg_url)
    try:
        async with engine.begin() as conn:
            result = await conn.execute(text(statement), params)
            return list(result.all()) if result.returns_rows else []
    finally:
        await engine.dispose()


async def audit_rows(pg_url: str, request_id: str) -> list[dict[str, Any]]:
    rows = await sql(
        pg_url,
        "SELECT user_id, action, entity, entity_id, before, after, host(ip) || '/' ||"
        " masklen(ip) AS ip, request_id, user_agent FROM audit_log WHERE request_id = :r",
        r=request_id,
    )
    return [dict(r._mapping) for r in rows]


def rid() -> dict[str, str]:
    return {"X-Request-ID": uuid.uuid4().hex}


def assert_no_secrets(row: dict[str, Any]) -> None:
    dumped = json.dumps(row, default=str).lower()
    assert not any(w.lower() in dumped for w in SECRET_WORDS), dumped


async def one_row(c: httpx.AsyncClient, pg_url: str, r: httpx.Response) -> dict[str, Any]:
    rows = await audit_rows(pg_url, r.headers["x-request-id"])
    assert len(rows) == 1, rows
    assert_no_secrets(rows[0])
    return rows[0]


@pytest.mark.integration
async def test_user_mutations_write_one_scrubbed_row_each(
    c: httpx.AsyncClient, email: str, pg_url: str
) -> None:
    me = (await login(c, email)).json()
    body = {"email": f"a-{uuid.uuid4().hex[:6]}@vtc.test", "display_name": "Anna"}
    headers = {**csrf(c), **rid(), "User-Agent": "pytest/" + "x" * 500}
    r = await c.post(
        USERS, json={**body, "password": PASSWORD, "roles": ["viewer"]}, headers=headers
    )
    assert r.status_code == 201
    uid = r.json()["id"]
    row = await one_row(c, pg_url, r)
    assert (row["user_id"], row["action"], row["entity"], row["entity_id"]) == (
        uuid.UUID(me["id"]),
        "user_created",
        "user",
        uid,
    )
    assert row["before"] is None
    assert row["after"]["roles"] == ["viewer"] and row["after"]["status"] == "active"
    # PDPA: identity stays in `users` only; the diff shows the field changed, not its value.
    assert row["after"]["email"] == row["after"]["display_name"] == "[redacted]"
    assert row["ip"] == "127.0.0.0/24"  # httpx ASGI client is 127.0.0.1
    assert row["request_id"] == r.headers["x-request-id"]
    assert row["user_agent"].startswith("pytest/") and len(row["user_agent"]) == 256

    r = await c.patch(f"{USERS}/{uid}", json={"status": "disabled"}, headers={**csrf(c), **rid()})
    row = await one_row(c, pg_url, r)
    assert (row["action"], row["before"], row["after"]) == (
        "user_updated",
        {"status": "active"},
        {"status": "disabled"},
    )

    r = await c.put(
        f"{USERS}/{uid}/roles", json={"roles": ["dispatcher"]}, headers={**csrf(c), **rid()}
    )
    row = await one_row(c, pg_url, r)
    assert (row["action"], row["before"], row["after"]) == (
        "user_roles_set",
        {"roles": ["viewer"]},
        {"roles": ["dispatcher"]},
    )


@pytest.mark.integration
async def test_cli_admin_creation_is_audited(email: str, pg_url: str) -> None:
    uid = (await sql(pg_url, "SELECT id FROM users WHERE email = :e", e=email))[0][0]
    rows = await sql(
        pg_url, "SELECT user_id, action, after FROM audit_log WHERE entity_id = :i", i=str(uid)
    )
    assert [tuple(r) for r in rows] == [
        (None, "user_created", {"roles": ["system_admin"], "status": "active", "via": "vtc-admin"})
    ]


@pytest.mark.integration
async def test_rejected_mutation_gets_one_generic_row(
    c: httpx.AsyncClient, email: str, pg_url: str
) -> None:
    await login(c, email)
    dup = {"email": email, "display_name": "D", "password": PASSWORD}
    r = await c.post(USERS, json=dup, headers={**csrf(c), **rid()})
    assert r.status_code == 409
    row = await one_row(c, pg_url, r)
    assert (row["action"], row["entity"], row["after"]) == (
        "http_request",
        "/api/v1/users",
        {"method": "POST", "status": 409},
    )


@pytest.mark.integration
async def test_login_logout_and_lockout_are_audited(
    c: httpx.AsyncClient, email: str, pg_url: str, settings: dict[str, Any]
) -> None:
    r = await login(c, email)
    ok = await one_row(c, pg_url, r)
    assert (ok["action"], ok["user_id"], ok["entity_id"]) == (
        "login_succeeded",
        uuid.UUID(r.json()["id"]),
        r.json()["id"],
    )
    r = await logout(c)
    assert (await one_row(c, pg_url, r))["action"] == "logout"

    actions = []
    async with client(c.app) as other:  # type: ignore[attr-defined]
        for _ in range(5):  # LOCKOUT_MAX_FAILURES default
            r = await login(other, email, "wrong password!")
            row = await one_row(other, pg_url, r)
            assert row["user_id"] is None and row["entity_id"] == ok["entity_id"]
            actions.append(row["action"])
        r = await login(other, f"nobody-{uuid.uuid4().hex[:6]}@vtc.test", "x")
        assert (await one_row(other, pg_url, r))["entity_id"] is None
    assert actions == ["login_failed"] * 4 + ["login_locked"]


@pytest.mark.integration
async def test_generic_mutating_route_is_audited_by_default(
    settings: dict[str, Any], email: str, pg_url: str
) -> None:
    app = create_app_with_route(settings)
    async with client(app) as c:
        await login(c, email)
        r = await c.post("/api/v1/_t/things/42", headers={**csrf(c), **rid()})
        assert r.status_code == 204
        row = await one_row(c, pg_url, r)
        assert (row["action"], row["entity"], row["entity_id"], row["after"]) == (
            "http_request",
            "/api/v1/_t/things/{thing_id}",
            None,
            {"method": "POST", "status": 204},
        )
        r = await c.get("/api/v1/_t/things/42", headers=rid())  # reads are not audited
        assert await audit_rows(pg_url, r.headers["x-request-id"]) == []


def create_app_with_route(settings: dict[str, Any]) -> Any:
    from vtc_api.app import create_app

    app = create_app(make_settings(**settings))
    deps = [Depends(require(Permission.MAP_VIEW))]
    app.add_api_route(
        "/api/v1/_t/things/{thing_id}", lambda thing_id: None, methods=["POST", "GET"],
        status_code=204, dependencies=deps,
    )  # fmt: skip
    return app


@pytest.mark.integration
async def test_failed_audit_write_rolls_back_the_mutation(
    c: httpx.AsyncClient, email: str, pg_url: str
) -> None:
    await login(c, email)
    await sql(
        pg_url,
        "CREATE FUNCTION fail_audit() RETURNS trigger LANGUAGE plpgsql AS"
        " $$ BEGIN RAISE EXCEPTION 'audit down'; END $$",
    )
    await sql(
        pg_url,
        "CREATE TRIGGER fail_audit BEFORE INSERT ON audit_log FOR EACH ROW"
        " WHEN (NEW.action = 'user_created') EXECUTE FUNCTION fail_audit()",
    )
    address = f"r-{uuid.uuid4().hex[:6]}@vtc.test"
    try:
        body = {"email": address, "display_name": "R", "password": PASSWORD}
        r = await c.post(USERS, json=body, headers=csrf(c))
    finally:
        await sql(pg_url, "DROP TRIGGER fail_audit ON audit_log")
        await sql(pg_url, "DROP FUNCTION fail_audit()")
    assert r.status_code == 500
    assert await sql(pg_url, "SELECT 1 FROM users WHERE email = :e", e=address) == []


@pytest.mark.integration
async def test_erase_pseudonymises_user_and_keeps_audit_rows(
    settings: dict[str, Any], email: str, pg_url: str
) -> None:
    async with client(c_app := create_app_with_route(settings)) as admin, client(c_app) as other:
        me = (await login(admin, email)).json()
        target = (await login(other, await add_user(pg_url, "viewer"))).json()
        before = await sql(pg_url, "SELECT * FROM audit_log ORDER BY id")

        r = await admin.post(f"{USERS}/{target['id']}/erase", headers={**csrf(admin), **rid()})
        assert r.status_code == 200
        body = r.json()
        assert body["email"].startswith("erased-") and body["email"].endswith("@invalid")
        assert (body["display_name"], body["status"]) == ("", "disabled")
        assert target["email"] not in r.text
        stored = await sql(
            pg_url,
            "SELECT password_hash, external_id FROM users WHERE id = :i",
            i=target["id"],
        )
        assert tuple(stored[0]) == (None, None)
        assert (await other.get("/api/v1/auth/me")).status_code == 401  # sessions killed

        row = await one_row(admin, pg_url, r)
        assert (row["action"], row["user_id"], row["entity_id"]) == (
            "user_erased",
            uuid.UUID(me["id"]),
            target["id"],
        )
        assert target["email"] not in json.dumps(row, default=str)
        after = await sql(pg_url, "SELECT * FROM audit_log ORDER BY id")
        assert after[: len(before)] == before  # earlier rows untouched

        r = await admin.post(f"{USERS}/{me['id']}/erase", headers=csrf(admin))
        assert error(r)[:2] == (409, "conflict")
        r = await admin.post(f"{USERS}/{uuid.uuid4()}/erase", headers=csrf(admin))
        assert r.status_code == 404


@pytest.mark.integration
async def test_audit_viewer_permissions_filters_and_pagination(
    c: httpx.AsyncClient, email: str, pg_url: str
) -> None:
    assert (await c.get(AUDIT)).status_code == 401
    await login(c, await add_user(pg_url, "gis_admin"))
    assert (await c.get(AUDIT)).status_code == 403
    assert (await c.get(AUDIT + "/export.csv")).status_code == 403

    async with client(c.app) as admin:  # type: ignore[attr-defined]
        me = (await login(admin, email)).json()
        marker = f"t_{uuid.uuid4().hex[:8]}"
        for i in range(3):
            await sql(
                pg_url,
                "INSERT INTO audit_log (user_id, action, entity, entity_id, ts)"
                " VALUES (:u, :a, 'thing', :e, now() - make_interval(days => :d))",
                u=me["id"], a=marker, e=str(i), d=i * 10,
            )  # fmt: skip
        page = (await admin.get(AUDIT, params={"action": marker, "limit": 2})).json()
        assert [i["entity_id"] for i in page["items"]] == ["2", "1"]  # newest id first
        assert page["next_before_id"] is not None
        rest = (
            await admin.get(
                AUDIT, params={"action": marker, "limit": 2, "before_id": page["next_before_id"]}
            )
        ).json()
        assert [i["entity_id"] for i in rest["items"]] == ["0"]
        assert rest["next_before_id"] is None

        since = (datetime.now(UTC) - timedelta(days=15)).isoformat()
        recent = (await admin.get(AUDIT, params={"action": marker, "from": since})).json()
        assert sorted(i["entity_id"] for i in recent["items"]) == ["0", "1"]
        until = (datetime.now(UTC) - timedelta(days=5)).isoformat()
        old = (await admin.get(AUDIT, params={"action": marker, "to": until})).json()
        assert sorted(i["entity_id"] for i in old["items"]) == ["1", "2"]
        other = {"action": marker, "user_id": str(uuid.uuid4())}
        assert (await admin.get(AUDIT, params=other)).json()["items"] == []
        mine = {"action": marker, "user_id": me["id"], "entity": "thing"}
        assert len((await admin.get(AUDIT, params=mine)).json()["items"]) == 3
        assert (await admin.get(AUDIT, params={"limit": 201})).status_code == 422
        assert (await admin.get(AUDIT, params={"from": "2026-01-01T00:00:00"})).status_code == 422


@pytest.mark.integration
async def test_csv_export_is_injection_safe(c: httpx.AsyncClient, email: str, pg_url: str) -> None:
    await login(c, email)
    marker = f"=cmd|' /C calc'!A{uuid.uuid4().hex[:6]}"
    await sql(
        pg_url,
        "INSERT INTO audit_log (action, entity, entity_id) VALUES (:a, '@entity', '-1')",
        a=marker,
    )
    r = await c.get(AUDIT + "/export.csv", params={"action": marker})
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/csv")
    assert "attachment" in r.headers["content-disposition"]
    rows = list(csv.reader(io.StringIO(r.text)))
    assert rows[0][:4] == ["id", "ts", "user_id", "action"]
    assert len(rows) == 2
    assert ["'" + marker, "'@entity", "'-1"] == rows[1][3:6]
