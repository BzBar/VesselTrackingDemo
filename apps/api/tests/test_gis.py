"""ArcGIS probe/feature proxies (T-108): recorded fixtures, server-side token, caps, access.

Upstream answers come from tests/fixtures/arcgis via a mock transport behind the real
safe_fetch, so allowlists and DNS checks still run. Real PostGIS + Redis via testcontainers.
"""

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from functools import partial
from pathlib import Path
from typing import Any

import httpx
import pytest
from api_settings import make_settings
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
from test_rbac import add_user, csrf
from vtc_api import gis
from vtc_api.app import create_app
from vtc_api.net.safe_fetch import EgressSettings, safe_fetch

pytestmark = pytest.mark.integration
FIXTURES = Path(__file__).parent / "fixtures/arcgis"
HOST = "gis.corp.internal"
INTERNAL = f"{HOST}:443"
SERVICE = f"https://{HOST}/arcgis/rest/services/USA/MapServer"
LAYER = f"https://{HOST}/arcgis/rest/services/Wildfire/FeatureServer/0"
TOKEN = "arc-t0ken-9f1e2d3c"
PROBE, FEATURE = "/api/v1/gis/arcgis/probe", "/api/v1/gis/arcgis/feature"
Respond = Callable[[httpx.Request], httpx.Response]


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


class Upstream:
    """Mock ArcGIS behind the real safe_fetch: records requests, optional delay."""

    def __init__(self, respond: Respond, delay: float = 0.0) -> None:
        self.respond, self.delay = respond, delay
        self.seen: list[httpx.Request] = []

    async def handler(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(request)
        await asyncio.sleep(self.delay)
        resp = self.respond(request)
        return httpx.Response(resp.status_code, headers=resp.headers, stream=resp.stream)


def install(
    app: Any, upstream: Upstream, internal: str = INTERNAL, egress: str = "", ip: str = "10.1.2.3"
) -> None:
    async def resolve(host: str, port: int) -> list[str]:
        return [ip]  # default private: reachable only because it is on INTERNAL_ALLOWLIST

    app.state.fetch = partial(
        safe_fetch,
        settings=EgressSettings(egress_allowlist=egress, internal_allowlist=internal),  # type: ignore[arg-type]
        resolver=resolve,
        transport=httpx.MockTransport(upstream.handler),
    )


def serve(content: bytes | Any, status: int = 200) -> Upstream:
    body = content if isinstance(content, bytes) else json.dumps(content).encode()
    return Upstream(lambda _: httpx.Response(status, content=body))


async def signed_in(settings: dict[str, Any], pg_url: str, *roles: str) -> httpx.AsyncClient:
    app = create_app(make_settings(**settings, arcgis_tokens={HOST: TOKEN}))
    c = client(app)
    await c.__aenter__()
    if roles:
        assert (await login(c, await add_user(pg_url, *roles))).status_code == 200
    return c


@pytest.fixture
async def admin(settings: dict[str, Any], pg_url: str) -> AsyncIterator[httpx.AsyncClient]:
    c = await signed_in(settings, pg_url, "gis_admin")
    yield c
    await c.__aexit__(None, None, None)


async def probe(c: httpx.AsyncClient, url: str) -> httpx.Response:
    return await c.post(PROBE, json={"url": url}, headers=csrf(c))


async def test_probe_mapserver_summary_with_server_side_token(admin: httpx.AsyncClient) -> None:
    up = serve(fixture("mapserver.json"))
    install(admin.app, up)  # type: ignore[attr-defined]
    with capture_logs() as logs:
        r = await probe(admin, SERVICE + "?f=html&foo=1")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert body["serviceName"] == "Layers"
    assert body["capabilities"] == "Map,Query,Data"
    assert body["tileInfo"] is False
    assert body["spatialReference"] == {"wkid": 4326, "latestWkid": 4326}
    assert body["extent"]["xmin"] == pytest.approx(-178.217598382)
    assert body["layers"][:2] == [{"id": 0, "name": "Cities"}, {"id": 1, "name": "Highways"}]
    assert "\n" not in body["description"]
    [sent] = up.seen
    assert sent.url.path == "/arcgis/rest/services/USA/MapServer"
    assert dict(sent.url.params) == {"f": "json"}  # browser query dropped
    assert sent.headers["X-Esri-Authorization"] == f"Bearer {TOKEN}"
    assert sent.headers["Host"] == HOST
    assert TOKEN not in r.text
    assert TOKEN not in repr(logs)


async def test_probe_featureserver_layer(admin: httpx.AsyncClient) -> None:
    install(admin.app, serve(fixture("featureserver-layer.json")))  # type: ignore[attr-defined]
    body = (await probe(admin, LAYER)).json()
    assert body["serviceName"] == "Wildfire Response Points"
    assert body["spatialReference"] == {"wkid": 102100, "latestWkid": 3857}
    assert body["layers"] == []


async def test_no_token_sent_to_hosts_without_one(admin: httpx.AsyncClient) -> None:
    up = serve(fixture("mapserver.json"))
    install(admin.app, up, internal="maps.corp.internal:443")  # type: ignore[attr-defined]
    url = "https://maps.corp.internal/arcgis/rest/services/USA/MapServer"
    assert (await probe(admin, url)).status_code == 200
    assert "X-Esri-Authorization" not in up.seen[0].headers


@pytest.mark.parametrize(
    ("url", "code"),
    [
        (SERVICE + "?token=from-browser", "token_in_url"),
        (SERVICE + "?TOKEN=from-browser", "token_in_url"),
        (f"https://{HOST}/arcgis/admin/machines", "invalid_url"),
        (f"https://{HOST}/arcgis/rest/services/USA/MapServer/export", "invalid_url"),
        ("http://[::1/arcgis/rest/services/USA/MapServer", "invalid_url"),
        (SERVICE.replace("https:", "http:"), "https_required"),  # never send a token in clear
    ],
)
async def test_probe_rejects_bad_urls(admin: httpx.AsyncClient, url: str, code: str) -> None:
    up = serve(fixture("mapserver.json"))
    install(admin.app, up)  # type: ignore[attr-defined]
    status, got, _ = error(await probe(admin, url))
    assert (status, got, up.seen) == (422, code, [])


BASE = f"https://{HOST}/arcgis/rest/services"


@pytest.mark.parametrize(
    "url",
    [
        BASE + "/%2e%2e/%2e%2e/%2e%2e/sharing/rest/x/MapServer",
        BASE + "/%2E%2E/x/MapServer",
        BASE + "/%252e%252e/x/MapServer",
        BASE + "/a%2fb/MapServer",
        BASE + "/a%5cb/MapServer",
        BASE + "/a%3fb/MapServer",
        BASE + "/a%23b/MapServer",
        BASE + "/a;b/MapServer",
        BASE + "/a\\b/MapServer",
        BASE + "/../x/MapServer",
        BASE + "/./x/MapServer",
        f"https://{HOST}/a/b/rest/services/x/MapServer",  # one prefix segment at most
        BASE + "/a/b/c/MapServer",  # one folder at most
    ],
)
async def test_path_tricks_are_refused(admin: httpx.AsyncClient, url: str) -> None:
    up = serve(fixture("mapserver.json"))
    install(admin.app, up)  # type: ignore[attr-defined]
    assert error(await probe(admin, url))[:2] == (422, "invalid_url")
    assert error(await admin.get(FEATURE, params={"url": url + "/0"}))[:2] == (422, "invalid_url")
    assert up.seen == []


async def test_validated_path_is_sent_unchanged(admin: httpx.AsyncClient) -> None:
    up = serve(fixture("mapserver.json"))
    install(admin.app, up)  # type: ignore[attr-defined]
    url = f"https://{HOST}/arcgis/rest/services/Folder/My_Svc.v2/MapServer"
    assert (await probe(admin, url)).status_code == 200
    assert up.seen[0].url.raw_path == b"/arcgis/rest/services/Folder/My_Svc.v2/MapServer?f=json"


async def test_too_many_positions_is_typed(
    admin: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gis, "MAX_POSITIONS", 10)
    ring = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]
    poly = {"type": "Polygon", "coordinates": [ring, ring, ring]}  # 15 positions
    payload = collection([{"type": "Feature", "geometry": poly, "properties": {}}])
    install(admin.app, serve(payload))  # type: ignore[attr-defined]
    assert error(await admin.get(FEATURE, params={"url": LAYER}))[:2] == (502, "too_many_positions")


async def test_egress_blocked_is_typed_and_leaks_no_host(admin: httpx.AsyncClient) -> None:
    up = serve(fixture("mapserver.json"))
    install(admin.app, up, internal="")  # type: ignore[attr-defined]
    r = await probe(admin, SERVICE)
    assert error(r)[:2] == (422, "host_not_allowed")
    assert HOST not in r.text and "10.1.2.3" not in r.text
    assert up.seen == []


@pytest.mark.parametrize(
    ("upstream", "status", "code"),
    [
        (serve({"error": {"code": 499, "message": "Token Required"}}), 502, "arcgis_error"),
        (serve(b"<html>login</html>"), 502, "bad_upstream_response"),
        (serve({"layers": "nope"}), 502, "bad_upstream_response"),
        (serve(b"{}", status=500), 502, "upstream_status"),
        (Upstream(lambda _: httpx.Response(200, content=b"{}"), delay=1.0), 504, "timeout"),
    ],
    ids=["arcgis-error", "html", "shape", "http-500", "timeout"],
)
async def test_probe_upstream_failures_are_typed(
    admin: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    upstream: Upstream,
    status: int,
    code: str,
) -> None:
    monkeypatch.setattr(gis, "TIMEOUT_S", 0.2)
    install(admin.app, upstream)  # type: ignore[attr-defined]
    r = await probe(admin, SERVICE)
    assert error(r)[:2] == (status, code)
    assert HOST not in r.text and TOKEN not in r.text


async def test_feature_query_forced_params(admin: httpx.AsyncClient) -> None:
    up = serve(fixture("featureserver-query.geojson"))
    install(admin.app, up)  # type: ignore[attr-defined]
    r = await admin.get(FEATURE, params={"url": LAYER + "/?where=1%3D0&f=html"})
    assert r.status_code == 200
    body = r.json()
    assert (body["ok"], body["truncated"]) == (True, True)  # recorded with 3 of many
    features = body["geojson"]["features"]
    assert body["geojson"]["type"] == "FeatureCollection" and len(features) == 3
    assert features[0]["geometry"]["type"] == "Point"
    assert features[0]["properties"]["objectid"] == features[0]["id"]
    [sent] = up.seen
    assert sent.url.path == "/arcgis/rest/services/Wildfire/FeatureServer/0/query"
    assert dict(sent.url.params) == {
        "where": "1=1",
        "outFields": "*",
        "outSR": "4326",
        "f": "geojson",
        "resultRecordCount": str(gis.MAX_FEATURES),
    }
    assert sent.headers["X-Esri-Authorization"] == f"Bearer {TOKEN}"
    assert TOKEN not in r.text


def collection(features: list[Any], **extra: Any) -> dict[str, Any]:
    return {"type": "FeatureCollection", "features": features, **extra}


def point(props: dict[str, Any] | None = None, i: int = 1) -> dict[str, Any]:
    geometry = {"type": "Point", "coordinates": [100.5, 13.7]}
    return {"type": "Feature", "id": i, "geometry": geometry, "properties": props or {}}


async def test_feature_caps_count_and_properties(admin: httpx.AsyncClient) -> None:
    big = {f"k{i}": i for i in range(gis.MAX_PROPERTIES + 20)}
    first = point({"long": "x" * 5000, "nested": {"a": 1}, "list": [1], "ok": True, **big})
    payload = collection([first] + [point(i=i) for i in range(gis.MAX_FEATURES + 50)])
    install(admin.app, serve(payload))  # type: ignore[attr-defined]
    body = (await admin.get(FEATURE, params={"url": LAYER})).json()
    assert body["truncated"] is True
    features = body["geojson"]["features"]
    assert len(features) == gis.MAX_FEATURES
    props = features[0]["properties"]
    assert len(props["long"]) == gis.MAX_STRING
    assert "nested" not in props and "list" not in props and props["ok"] is True
    assert len(props) == gis.MAX_PROPERTIES


async def test_feature_upstream_transfer_limit_is_reported(admin: httpx.AsyncClient) -> None:
    payload = collection([point()], properties={"exceededTransferLimit": True})
    install(admin.app, serve(payload))  # type: ignore[attr-defined]
    assert (await admin.get(FEATURE, params={"url": LAYER})).json()["truncated"] is True


@pytest.mark.parametrize(
    "payload",
    [
        {"type": "Feature", "geometry": None, "properties": {}},
        collection([{"type": "Feature", "geometry": {"type": "Point", "coordinates": ["1", 2]}}]),
        collection([{"type": "Feature", "geometry": {"type": "Point", "coordinates": [1]}}]),
        collection([{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [1, 2]}}]),
        collection([{"type": "Feature", "geometry": {"type": "Circle", "coordinates": [1, 2]}}]),
        b'{"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": '
        b'{"type": "Point", "coordinates": [NaN, 1]}}]}',
        b"[" * 100_000 + b"]" * 100_000,
    ],
    ids=[
        "not-collection",
        "string-coord",
        "short-position",
        "flat-polygon",
        "unknown",
        "nan",
        "deep",
    ],
)
async def test_feature_bad_geojson_is_rejected(admin: httpx.AsyncClient, payload: Any) -> None:
    install(admin.app, serve(payload))  # type: ignore[attr-defined]
    r = await admin.get(FEATURE, params={"url": LAYER})
    assert error(r)[:2] == (502, "bad_upstream_response")


async def test_feature_response_bytes_capped(
    admin: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(gis, "FEATURE_MAX_BYTES", 512)
    install(admin.app, serve(fixture("featureserver-query.geojson")))  # type: ignore[attr-defined]
    r = await admin.get(FEATURE, params={"url": LAYER})
    assert error(r)[:2] == (502, "response_too_large")


async def test_feature_needs_a_layer_url(admin: httpx.AsyncClient) -> None:
    up = serve(fixture("featureserver-query.geojson"))
    install(admin.app, up)  # type: ignore[attr-defined]
    for url in (SERVICE, LAYER + "/query", LAYER + "?token=x"):
        assert error(await admin.get(FEATURE, params={"url": url}))[0] == 422
    assert up.seen == []


@pytest.mark.parametrize(
    ("roles", "status"), [((), 401), (("viewer",), 403), (("dispatcher",), 403)]
)
async def test_gis_routes_need_gis_admin(
    settings: dict[str, Any], pg_url: str, roles: tuple[str, ...], status: int
) -> None:
    c = await signed_in(settings, pg_url, *roles)
    try:
        up = serve(fixture("mapserver.json"))
        install(c.app, up)  # type: ignore[attr-defined]
        token = c.cookies.get("vtc_csrf") or (await c.get("/api/v1/auth/csrf")).json()["csrf_token"]
        r1 = await c.post(PROBE, json={"url": SERVICE}, headers={"X-CSRF-Token": token})
        r2 = await c.get(FEATURE, params={"url": LAYER})
        assert (r1.status_code, r2.status_code, up.seen) == (status, status, [])
    finally:
        await c.__aexit__(None, None, None)


def test_arcgis_tokens_setting_normalises_hosts() -> None:
    s = make_settings(arcgis_tokens={"GIS.Corp.Internal.": TOKEN})
    assert list(s.arcgis_tokens) == ["gis.corp.internal"]
    assert TOKEN not in repr(s)
    for bad in ({"gis.corp.internal:443": "t"}, "not json", '["t"]'):
        with pytest.raises(ValueError):
            make_settings(arcgis_tokens=bad)
    assert make_settings(arcgis_tokens="").arcgis_tokens == {}
    raw = make_settings(arcgis_tokens='{"gis.corp.internal": "t"}').arcgis_tokens
    assert raw["gis.corp.internal"].get_secret_value() == "t"
