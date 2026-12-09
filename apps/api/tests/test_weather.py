"""Weather proxies (T-107): legacy contract, fallback, Redis cache, single-flight, access.

Contract cases in packages/fixtures/weather.json are legacy/server.ts output for canned upstream
bodies (frozen: generated before the legacy server was retired in T-110). Real PostGIS + Redis via
testcontainers. Needs Docker.
"""

import asyncio
import json
import re
from collections.abc import AsyncIterator, Callable
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from redis import Redis
from test_auth import (  # pytest fixtures: see per-file-ignores
    client,
    email,
    error,
    login,
    pg_url,
    redis_server,
    redis_url,
    settings,
)
from test_rbac import add_user
from vtc_api import weather
from vtc_api.net.safe_fetch import EgressSettings, safe_fetch

pytestmark = pytest.mark.integration
FIXTURES = json.loads(
    (Path(__file__).resolve().parents[3] / "packages/fixtures/weather.json").read_text()
)
FEEDS = {"wind": "api.open-meteo.com", "marine": "marine-api.open-meteo.com"}
ISO_Z = re.compile(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z")
Respond = Callable[[httpx.Request], httpx.Response]


class Upstream:
    """MockTransport behind the real safe_fetch: counts calls, optional delay."""

    def __init__(self, respond: Respond, delay: float = 0.0) -> None:
        self.respond, self.delay, self.calls = respond, delay, 0

    async def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        await asyncio.sleep(self.delay)
        resp = self.respond(request)
        return httpx.Response(resp.status_code, headers=resp.headers, stream=resp.stream)


def install(app: Any, upstream: Upstream, egress: str = ",".join(weather.UPSTREAM_HOSTS)) -> None:
    async def resolve(host: str, port: int) -> list[str]:
        return ["93.184.216.34"]

    app.state.fetch = partial(
        safe_fetch,
        settings=EgressSettings(egress_allowlist=egress),  # type: ignore[arg-type]
        resolver=resolve,
        transport=httpx.MockTransport(upstream.handler),
    )


def body(status: int, payload: Any) -> Respond:
    return lambda _: httpx.Response(status, json=payload)


@pytest.fixture
async def viewer(settings: dict[str, Any], pg_url: str) -> AsyncIterator[httpx.AsyncClient]:
    async with client(weather_app(settings)) as c:
        await login(c, await add_user(pg_url, "viewer"))
        yield c


def weather_app(settings: dict[str, Any]) -> Any:
    from vtc_api.app import create_app

    return create_app(make_settings(**settings))


@pytest.mark.parametrize("case", FIXTURES, ids=[c["name"] for c in FIXTURES])
async def test_matches_legacy_output(viewer: httpx.AsyncClient, case: dict[str, Any]) -> None:
    up = case["upstream"]
    install(viewer.app, Upstream(body(up["status"], up["body"])))  # type: ignore[attr-defined]
    r = await viewer.get(f"/api/v1/weather/{case['feed']}")
    assert r.status_code == 200
    got = r.json()
    assert ISO_Z.fullmatch(got.pop("fetchedAt"))
    assert got == case["expected"]


@pytest.mark.parametrize("feed", ["wind", "marine", "radar"])
async def test_egress_blocked_gives_fallback(viewer: httpx.AsyncClient, feed: str) -> None:
    up = Upstream(body(200, {}))
    install(viewer.app, up, egress="")  # type: ignore[attr-defined]
    got = (await viewer.get(f"/api/v1/weather/{feed}")).json()
    assert up.calls == 0
    expected = next(c for c in FIXTURES if c["feed"] == feed and "503" in c["name"])["expected"]
    assert {k: v for k, v in got.items() if k != "fetchedAt"} == expected
    assert got.get("source", "fallback-")[:9] == "fallback-"


@pytest.mark.parametrize(
    "content",
    [
        b'{"not": "a list"}',
        json.dumps([{"current": {"wind_speed_10m": "fast"}}] * 49).encode(),
        json.dumps([{"current": {"wind_speed_10m": float("nan")}}] * 49).encode(),
        b"<html>not json</html>",
    ],
    ids=["object", "string-number", "nan", "html"],
)
async def test_bad_shape_gives_fallback(viewer: httpx.AsyncClient, content: bytes) -> None:
    install(viewer.app, Upstream(lambda _: httpx.Response(200, content=content)))  # type: ignore[attr-defined]
    assert (await viewer.get("/api/v1/weather/wind")).json()["source"] == "fallback-monsoon"


@pytest.mark.parametrize(
    "radar",
    [
        {"host": "https://evil.example", "radar": {"past": [{"time": 1, "path": "/v2/radar/1"}]}},
        {"host": "http://tilecache.rainviewer.com", "radar": {"past": [{"time": 1, "path": "/x"}]}},
        {"radar": {"past": [{"time": 1, "path": "@evil.example/x"}]}},
        {"radar": {"past": [{"time": 1, "path": "/v2/../x?y"}]}},
    ],
)
async def test_radar_rejects_foreign_tile_hosts(
    viewer: httpx.AsyncClient, radar: dict[str, Any]
) -> None:
    install(viewer.app, Upstream(body(200, radar)))  # type: ignore[attr-defined]
    got = (await viewer.get("/api/v1/weather/radar")).json()
    assert (got["available"], got["tileUrl"]) == (False, None)


async def test_live_cached_ten_minutes_fallback_one(
    viewer: httpx.AsyncClient, redis_url: str
) -> None:
    live = next(c for c in FIXTURES if c["name"] == "marine live")["upstream"]["body"]
    up = Upstream(body(200, live))
    install(viewer.app, up)  # type: ignore[attr-defined]
    first = (await viewer.get("/api/v1/weather/marine")).json()
    assert (await viewer.get("/api/v1/weather/marine")).json() == first
    assert up.calls == 1
    r = Redis.from_url(redis_url)
    assert 590 < r.ttl("weather:marine") <= 600

    down = Upstream(body(500, {}))
    install(viewer.app, down)  # type: ignore[attr-defined]
    assert (await viewer.get("/api/v1/weather/wind")).json()["source"] == "fallback-monsoon"
    assert 50 < r.ttl("weather:wind") <= 60


async def test_fifty_concurrent_requests_one_upstream_call(viewer: httpx.AsyncClient) -> None:
    live = next(c for c in FIXTURES if c["name"] == "wind live")["upstream"]["body"]
    up = Upstream(body(200, live), delay=0.5)
    install(viewer.app, up)  # type: ignore[attr-defined]
    results = await asyncio.gather(*(viewer.get("/api/v1/weather/wind") for _ in range(50)))
    assert {r.json()["source"] for r in results} == {"open-meteo-live"}
    assert up.calls == 1


async def test_waiter_falls_back_when_lock_holder_stalls(
    viewer: httpx.AsyncClient, redis_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(weather, "WAIT_S", 0.3)
    Redis.from_url(redis_url).set("weather:wind:lock", "someone-else", px=10_000)
    up = Upstream(body(200, []))
    install(viewer.app, up)  # type: ignore[attr-defined]
    got = (await viewer.get("/api/v1/weather/wind")).json()
    assert (got["source"], up.calls) == ("fallback-monsoon", 0)
    assert Redis.from_url(redis_url).get("weather:wind") is None  # holder decides what is cached


async def test_lock_released_only_by_its_owner(redis_url: str) -> None:
    from redis.asyncio import Redis as AsyncRedis

    r = AsyncRedis.from_url(redis_url, decode_responses=True)

    async def live() -> dict[str, Any]:
        await r.set("weather:x:lock", "stolen")  # lock expired and another worker took it
        return {"v": 1}

    assert await weather.cached(r, "x", live, lambda: {"v": 0}) == {"v": 1}
    assert await r.get("weather:x:lock") == "stolen"
    await r.aclose()


async def test_needs_session_and_map_view(
    settings: dict[str, Any], pg_url: str, email: str
) -> None:
    async with client(weather_app(settings)) as c:
        install(c.app, Upstream(body(500, {})))
        for feed in ("wind", "marine", "radar"):
            assert error(await c.get(f"/api/v1/weather/{feed}"))[:2] == (401, "unauthorized")
        await login(c, await add_user(pg_url))  # signed in, no role
        assert (await c.get("/api/v1/weather/wind")).status_code == 403
    async with client(weather_app(settings)) as c:
        install(c.app, Upstream(body(500, {})))
        await login(c, email)  # system_admin
        assert (await c.get("/api/v1/weather/radar")).status_code == 200
