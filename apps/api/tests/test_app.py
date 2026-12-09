"""HTTP hardening, health and error shape (SPEC §5.3, gap G6). DB/Redis probes are stubbed."""

from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from fastapi import Depends, FastAPI
from pydantic import BaseModel
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware
from vtc_api.app import create_app
from vtc_api.auth import public

Probe = Callable[[], Awaitable[None]]


async def ok() -> None:
    return None


async def down() -> None:
    raise ConnectionRefusedError("secret-host:5432 refused")


def build(probes: dict[str, Probe] | None = None, **kw: Any) -> FastAPI:
    probes = probes if probes is not None else {"postgres": ok, "redis": ok}
    return create_app(make_settings(**kw), probes=probes)


def client(app: FastAPI, host: str = "vtc.test") -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=f"http://{host}")


async def test_healthz() -> None:
    async with client(build({"postgres": down, "redis": down})) as c:
        r = await c.get("/healthz")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


async def test_readyz_ok() -> None:
    async with client(build()) as c:
        r = await c.get("/readyz")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "checks": {"postgres": "ok", "redis": "ok"}}


@pytest.mark.parametrize("failing", ["postgres", "redis"])
async def test_readyz_503_names_failed_dependency(failing: str) -> None:
    probes: dict[str, Probe] = {"postgres": ok, "redis": ok, failing: down}
    async with client(build(probes)) as c:
        r = await c.get("/readyz")
    assert r.status_code == 503
    assert r.json()["checks"][failing] == "down"
    assert "secret-host" not in r.text


async def test_readyz_real_probes_report_unreachable_services() -> None:
    settings = make_settings(
        database_url="postgresql+asyncpg://vtc:pw@127.0.0.1:1/vtc",
        redis_url="redis://127.0.0.1:1/0",
    )
    async with client(create_app(settings)) as c:
        r = await c.get("/readyz")
    assert r.status_code == 503
    assert r.json()["checks"] == {"postgres": "down", "redis": "down"}


async def test_security_headers_present() -> None:
    async with client(build()) as c:
        r = await c.get("/healthz")
    h = r.headers
    assert "default-src 'self'" in h["content-security-policy"]
    assert "frame-ancestors 'none'" in h["content-security-policy"]
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"
    assert h["referrer-policy"] == "no-referrer"
    assert "camera=()" in h["permissions-policy"]
    assert "strict-transport-security" not in h


@pytest.mark.parametrize("profile", ["enterprise_test", "production"])
async def test_hsts_outside_development(profile: str) -> None:
    async with client(build(app_profile=profile)) as c:
        r = await c.get("/healthz")
    assert r.headers["strict-transport-security"].startswith("max-age=")


async def test_cors_allows_listed_origin() -> None:
    async with client(build()) as c:
        r = await c.get("/healthz", headers={"Origin": "https://vtc.test"})
    assert r.headers["access-control-allow-origin"] == "https://vtc.test"
    assert r.headers["access-control-allow-credentials"] == "true"


async def test_cors_denies_other_origin() -> None:
    async with client(build()) as c:
        r = await c.options(
            "/api/v1/x",
            headers={"Origin": "https://evil.test", "Access-Control-Request-Method": "POST"},
        )
    assert r.status_code == 400
    assert "access-control-allow-origin" not in r.headers


async def test_untrusted_host_rejected() -> None:
    async with client(build(), host="evil.test") as c:
        r = await c.get("/healthz")
    assert r.status_code == 400


CSRF_PAIR = {"X-CSRF-Token": "t", "Cookie": "vtc_csrf=t"}  # pre-session double-submit


def echo_app() -> FastAPI:
    class Item(BaseModel):
        name: str

    app = build()

    @app.post("/api/v1/echo", dependencies=[Depends(public)])
    async def echo(item: Item) -> Item:
        return item

    @app.get("/api/v1/boom", dependencies=[Depends(public)])
    async def boom() -> None:
        raise RuntimeError("db password=hunter2")

    return app


async def test_body_too_large_413() -> None:
    async with client(echo_app()) as c:
        r = await c.post("/api/v1/echo", content=b"x" * (2 * 1024 * 1024 + 1))
    assert r.status_code == 413
    assert r.json()["error"]["code"] == "payload_too_large"


async def test_chunked_body_too_large_413() -> None:
    async def chunks() -> Any:
        for _ in range(3):
            yield b"x" * (1024 * 1024)

    async with client(echo_app()) as c:
        r = await c.post("/api/v1/echo", content=chunks(), headers=CSRF_PAIR)
    assert r.status_code == 413


async def test_validation_error_shape() -> None:
    async with client(echo_app()) as c:
        r = await c.post("/api/v1/echo", json={}, headers={"X-Request-ID": "req-1", **CSRF_PAIR})
    assert r.status_code == 422
    assert r.json() == {
        "error": {
            "code": "validation_error",
            "message": "body.name: Field required",
            "request_id": "req-1",
        }
    }


async def test_not_found_uses_error_shape() -> None:
    async with client(build()) as c:
        r = await c.get("/api/v1/nope")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


async def test_unhandled_exception_500_without_trace() -> None:
    async with client(echo_app()) as c:
        r = await c.get("/api/v1/boom")
    assert r.status_code == 500
    body = r.json()["error"]
    assert body["code"] == "internal_error"
    assert body["request_id"] == r.headers["x-request-id"]
    assert "hunter2" not in r.text and "Traceback" not in r.text
    assert r.headers["x-content-type-options"] == "nosniff"


async def test_request_id_echoed_when_well_formed() -> None:
    async with client(build()) as c:
        r = await c.get("/healthz", headers={"X-Request-ID": "abc-123"})
    assert r.headers["x-request-id"] == "abc-123"


async def test_request_id_replaced_when_malformed() -> None:
    async with client(build()) as c:
        r = await c.get("/healthz", headers={"X-Request-ID": "bad id\x7f" + "x" * 200})
    rid = r.headers["x-request-id"]
    assert len(rid) == 32 and rid.isalnum()


async def test_docs_enabled_in_development() -> None:
    async with client(build()) as c:
        assert (await c.get("/api/openapi.json")).status_code == 200
        assert (await c.get("/api/docs")).status_code == 200


async def test_docs_disabled_in_production() -> None:
    async with client(build(app_profile="production")) as c:
        assert (await c.get("/api/openapi.json")).status_code == 404
        assert (await c.get("/api/docs")).status_code == 404


async def test_slash_redirect_behind_proxy_keeps_https_and_port() -> None:
    # Mirrors compose: uvicorn --forwarded-allow-ips '*' behind nginx sending Host $http_host.
    app = build(allowed_hosts="localhost")

    @app.get("/api/v1/items/")
    async def items() -> list[str]:
        return []

    proxied = ProxyHeadersMiddleware(app, trusted_hosts="*")  # type: ignore[arg-type]
    # uvicorn and httpx type ASGI apps differently; the runtime contract is the same.
    transport = httpx.ASGITransport(app=proxied, client=("172.18.0.5", 40000))  # type: ignore[arg-type]
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost:8443") as c:
        r = await c.get("/api/v1/items", headers={"X-Forwarded-Proto": "https"})
    assert r.status_code == 307
    assert r.headers["location"] == "https://localhost:8443/api/v1/items/"
