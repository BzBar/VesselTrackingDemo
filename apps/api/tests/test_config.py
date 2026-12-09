"""Configuration CRUD (T-109): geofences, shapefile import, bookmarks, GIS layers, basemaps.

Real PostGIS + Redis via testcontainers (fixtures shared with test_auth). Needs Docker.
"""

import json
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from redis.asyncio import Redis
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
from test_shapefiles import CORRIDOR, corridor_zip
from test_sources import sql
from vtc_api.app import create_app
from vtc_api.net.safe_fetch import EgressSettings

pytestmark = pytest.mark.integration
GEOFENCES, BOOKMARKS, LAYERS, BASEMAPS = (
    f"/api/v1/{p}" for p in ("geofences", "bookmarks", "gis/layers", "basemaps")
)
SQUARE = [[9.0, 101.0], [9.0, 101.5], [9.5, 101.5], [9.5, 101.0], [9.0, 101.0]]  # [lat, lon]
SignIn = Callable[..., Awaitable[httpx.AsyncClient]]


@pytest.fixture
async def sign_in(settings: dict[str, Any], pg_url: str) -> AsyncIterator[SignIn]:
    """sign_in(*roles) -> a client signed in with those roles (none = anonymous)."""
    clients: list[Any] = []

    async def make(*roles: str) -> httpx.AsyncClient:
        c = client(create_app(make_settings(**settings)))
        await c.__aenter__()
        clients.append(c)
        if roles:
            assert (await login(c, await add_user(pg_url, *roles))).status_code == 200
        else:
            await c.get("/api/v1/auth/csrf")
        return c

    yield make
    for c in clients:
        await c.__aexit__(None, None, None)


@asynccontextmanager
async def published(redis_url: str) -> AsyncIterator[list[dict[str, Any]]]:
    """Collects config.changed messages sent inside the block."""
    redis = Redis.from_url(redis_url, decode_responses=True)
    pubsub = redis.pubsub()
    await pubsub.subscribe("config.changed")
    await pubsub.get_message(timeout=1)  # subscribe confirmation
    seen: list[dict[str, Any]] = []
    try:
        yield seen
    finally:
        while msg := await pubsub.get_message(ignore_subscribe_messages=True, timeout=0.5):
            seen.append(json.loads(msg["data"]))
        await pubsub.aclose()
        await redis.aclose()


async def audit_actions(pg_url: str, entity_id: str) -> list[str]:
    rows = await sql(
        pg_url, "SELECT action FROM audit_log WHERE entity_id = :i ORDER BY id", i=entity_id
    )
    return [r[0] for r in rows]


def zone(**over: Any) -> dict[str, Any]:
    return {
        "name": "Exclusion Alpha",
        "geometry": {"kind": "polygon", "rings": [SQUARE]},
        "ruleType": "exclusion_breach",
        "severity": "critical",
        "color": "#EF4444",
        **over,
    }


# --- geofences ---


async def test_geofence_crud_is_audited_and_published(
    sign_in: SignIn, pg_url: str, redis_url: str
) -> None:
    c = await sign_in("gis_admin")
    async with published(redis_url) as messages:
        r = await c.post(GEOFENCES, json=zone(), headers=csrf(c))
        assert r.status_code == 201, r.text
        poly = r.json()
        gid = poly["id"]
        assert poly["geometry"] == {"kind": "polygon", "rings": [SQUARE]}
        assert (poly["ruleType"], poly["targetMode"], poly["source"]) == (
            "exclusion_breach",
            "all",
            "drawn",
        )
        circle = {"kind": "circle", "center": [9.2, 101.2], "radiusNm": 3.5}
        r = await c.put(
            f"{GEOFENCES}/{gid}", json=zone(geometry=circle, maxSpeedKts=8), headers=csrf(c)
        )
        assert r.status_code == 200, r.text
        assert (r.json()["geometry"], r.json()["maxSpeedKts"]) == (circle, 8)
        assert (await c.get(f"{GEOFENCES}/{gid}")).json() == r.json()
        listed = (await c.get(GEOFENCES, params={"limit": 200})).json()
        assert gid in [z["id"] for z in listed["items"]] and listed["limit"] == 200
        assert (await c.delete(f"{GEOFENCES}/{gid}", headers=csrf(c))).status_code == 204
        assert (await c.get(f"{GEOFENCES}/{gid}")).status_code == 404
    assert await audit_actions(pg_url, gid) == [
        "geofence_created",
        "geofence_updated",
        "geofence_deleted",
    ]
    assert messages == [
        {"entity": "geofence", "id": gid, "action": a} for a in ("created", "updated", "deleted")
    ]


BOWTIE = [[9.0, 101.0], [9.5, 101.5], [9.0, 101.5], [9.5, 101.0], [9.0, 101.0]]


@pytest.mark.parametrize(
    ("geometry", "message"),
    [
        ({"kind": "polygon", "rings": [SQUARE[:-1]]}, "closed"),
        ({"kind": "polygon", "rings": [[[91, 101], [91, 102], [92, 102], [91, 101]]]}, "WGS84"),
        ({"kind": "polygon", "rings": [[[9, 101]] * 5001]}, "5000 vertices"),
        ({"kind": "polygon", "rings": []}, "outer ring"),
        ({"kind": "polygon", "rings": [BOWTIE]}, "invalid polygon"),
        ({"kind": "circle", "center": [9, 101], "radiusNm": 0}, "radiusNm"),
        ({"kind": "circle", "center": [9, 101], "radiusNm": 1001}, "radiusNm"),
        ({"kind": "circle", "center": [9, 181], "radiusNm": 1}, "WGS84"),
    ],
    ids=[
        "open-ring",
        "out-of-bounds",
        "too-many",
        "no-ring",
        "self-intersect",
        "radius-0",
        "radius-big",
        "center",
    ],
)
async def test_invalid_geometry_is_422(sign_in: SignIn, geometry: Any, message: str) -> None:
    c = await sign_in("gis_admin")
    r = await c.post(GEOFENCES, json=zone(geometry=geometry), headers=csrf(c))
    assert r.status_code == 422 and message in error(r)[2], r.text


async def test_geofence_field_validation(sign_in: SignIn) -> None:
    c = await sign_in("system_admin")
    for bad in ({"color": "red"}, {"name": ""}, {"severity": "fatal"}, {"maxSpeedKts": -1}):
        assert (await c.post(GEOFENCES, json=zone(**bad), headers=csrf(c))).status_code == 422


@pytest.mark.parametrize(
    ("roles", "status"), [((), 401), (("viewer",), 403), (("dispatcher",), 403)]
)
async def test_geofence_writes_need_geofences_manage(
    sign_in: SignIn, roles: tuple[str, ...], status: int
) -> None:
    admin = await sign_in("gis_admin")
    gid = (await admin.post(GEOFENCES, json=zone(), headers=csrf(admin))).json()["id"]
    c = await sign_in(*roles)
    assert (await c.post(GEOFENCES, json=zone(), headers=csrf(c))).status_code == status
    assert (await c.put(f"{GEOFENCES}/{gid}", json=zone(), headers=csrf(c))).status_code == status
    assert (await c.delete(f"{GEOFENCES}/{gid}", headers=csrf(c))).status_code == status
    assert (await c.get(GEOFENCES)).status_code == (200 if roles else 401)  # map:view reads


def upload(data: bytes, name: str = "gulf_corridor.zip") -> dict[str, Any]:
    return {"files": {"file": (name, data, "application/zip")}}


async def test_shapefile_import_creates_audited_geofences(
    sign_in: SignIn, pg_url: str, redis_url: str
) -> None:
    c = await sign_in("gis_admin")
    async with published(redis_url) as messages:
        r = await c.post(f"{GEOFENCES}/import/shapefile", headers=csrf(c), **upload(corridor_zip()))
    assert r.status_code == 201, r.text
    zones = r.json()
    assert [z["name"] for z in zones] == ["Pipeline A", "gulf_corridor #2"]
    assert {(z["source"], z["ruleType"], z["color"]) for z in zones} == {
        ("shapefile", "entry_exit", "#06B6D4")
    }
    assert zones[1]["geometry"]["rings"][0][0] == [CORRIDOR[1][0][1], CORRIDOR[1][0][0]]
    for z in zones:
        assert await audit_actions(pg_url, z["id"]) == ["geofence_created"]
    assert [m["id"] for m in messages] == [z["id"] for z in zones]


async def test_shapefile_import_rejections(sign_in: SignIn) -> None:
    c = await sign_in("gis_admin")
    url = f"{GEOFENCES}/import/shapefile"
    slip = corridor_zip(**{"../../etc/x.shp": b""})
    assert error(await c.post(url, headers=csrf(c), **upload(slip)))[:2] == (
        422,
        "validation_error",
    )
    foreign = corridor_zip(**{"run.sh": "#!/bin/sh"})
    assert "only .shp" in error(await c.post(url, headers=csrf(c), **upload(foreign)))[2]
    big = upload(b"\0" * (2 * 1024 * 1024 + 1), "big.zip")
    assert (await c.post(url, headers=csrf(c), **big)).status_code == 413
    viewer = await sign_in("viewer")
    assert (
        await viewer.post(url, headers=csrf(viewer), **upload(corridor_zip()))
    ).status_code == 403


# --- bookmarks ---


def mark(**over: Any) -> dict[str, Any]:
    return {"label": "Sector 7", "center": [9.1, 101.3], "zoom": 9, **over}


async def test_personal_bookmarks_are_private(sign_in: SignIn, pg_url: str) -> None:
    alice, bob = await sign_in("viewer"), await sign_in("dispatcher")
    r = await alice.post(BOOKMARKS, json=mark(), headers=csrf(alice))
    assert r.status_code == 201, r.text
    mine = r.json()
    bid = mine["id"]
    assert (mine["center"], mine["zoom"], mine["shared"]) == ([9.1, 101.3], 9, False)
    # IDOR: another user's personal bookmark does not exist for bob.
    assert (await bob.get(f"{BOOKMARKS}/{bid}")).status_code == 404
    assert (
        await bob.put(f"{BOOKMARKS}/{bid}", json=mark(label="x"), headers=csrf(bob))
    ).status_code == 404
    assert (await bob.delete(f"{BOOKMARKS}/{bid}", headers=csrf(bob))).status_code == 404
    assert bid not in [b["id"] for b in (await bob.get(BOOKMARKS)).json()["items"]]
    r = await alice.put(f"{BOOKMARKS}/{bid}", json=mark(label="Renamed"), headers=csrf(alice))
    assert r.json()["label"] == "Renamed"
    assert (await alice.delete(f"{BOOKMARKS}/{bid}", headers=csrf(alice))).status_code == 204
    assert await audit_actions(pg_url, bid) == [
        "bookmark_created",
        "bookmark_updated",
        "bookmark_deleted",
    ]


async def test_shared_bookmarks_need_shared_permission(sign_in: SignIn) -> None:
    viewer, gis = await sign_in("viewer"), await sign_in("gis_admin")
    assert (
        await viewer.post(BOOKMARKS, json=mark(shared=True), headers=csrf(viewer))
    ).status_code == 403
    shared = (await gis.post(BOOKMARKS, json=mark(shared=True), headers=csrf(gis))).json()
    sid = shared["id"]
    assert shared["shared"] is True
    assert (await viewer.get(f"{BOOKMARKS}/{sid}")).json() == shared  # everyone reads shared
    assert (
        await viewer.put(f"{BOOKMARKS}/{sid}", json=mark(), headers=csrf(viewer))
    ).status_code == 403
    assert (await viewer.delete(f"{BOOKMARKS}/{sid}", headers=csrf(viewer))).status_code == 403
    own = (await viewer.post(BOOKMARKS, json=mark(), headers=csrf(viewer))).json()
    r = await viewer.put(f"{BOOKMARKS}/{own['id']}", json=mark(shared=True), headers=csrf(viewer))
    assert r.status_code == 403  # cannot publish a personal bookmark either
    assert (await gis.delete(f"{BOOKMARKS}/{sid}", headers=csrf(gis))).status_code == 204


@pytest.mark.parametrize(
    "bad", [{"zoom": 23}, {"center": [91, 0]}, {"center": [0, 181]}, {"label": ""}]
)
async def test_bookmark_validation(sign_in: SignIn, bad: dict[str, Any]) -> None:
    c = await sign_in("viewer")
    assert (await c.post(BOOKMARKS, json=mark(**bad), headers=csrf(c))).status_code == 422


# --- GIS layers ---


def feature(lon: float, lat: float, **props: Any) -> dict[str, Any]:
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": props,
    }


def layer(features: list[dict[str, Any]], **over: Any) -> dict[str, Any]:
    return {
        "name": "Platforms",
        "kind": "shapefile",
        "style": {"color": "#06B6D4", "opacity": 0.9},
        "geojson": {"type": "FeatureCollection", "features": features},
        **over,
    }


async def test_layer_features_by_bbox(sign_in: SignIn, pg_url: str) -> None:
    c = await sign_in("gis_admin")
    square = {"type": "Polygon", "coordinates": [[[101, 9], [102, 9], [102, 10], [101, 9]]]}
    body = layer(
        [
            feature(101.5, 9.5, name="in", nested={"x": 1}),
            feature(105.0, 12.0, name="out"),
            {"type": "Feature", "geometry": square, "properties": None},
            {"type": "Feature", "geometry": None, "properties": {}},  # skipped
        ]
    )
    r = await c.post(LAYERS, json=body, headers=csrf(c))
    assert r.status_code == 201, r.text
    lid = r.json()["id"]
    assert (r.json()["feature_count"], r.json()["style"]) == (
        3,
        {"color": "#06B6D4", "opacity": 0.9},
    )
    viewer = await sign_in("viewer")
    url = f"{LAYERS}/{lid}/features"
    got = (await viewer.get(url, params={"bbox": "101,9,101.6,9.6"})).json()
    assert got["truncated"] is False
    feats = got["geojson"]["features"]
    assert [f["properties"] for f in feats] == [{"name": "in"}, {}]  # nested props dropped
    assert feats[0]["geometry"] == {"type": "Point", "coordinates": [101.5, 9.5]}
    capped = (await viewer.get(url, params={"limit": 2})).json()
    assert (len(capped["geojson"]["features"]), capped["truncated"]) == (2, True)
    for bad in ("1,2,3", "101,9,100,10", "a,b,c,d", "0,0,0,91", "nan,0,1,1"):
        assert (await viewer.get(url, params={"bbox": bad})).status_code == 422, bad
    assert (await viewer.get(f"{LAYERS}/{uuid.uuid4()}/features")).status_code == 404
    # PUT without geojson keeps the features; with one replaces them.
    meta = {k: v for k, v in body.items() if k != "geojson"} | {"name": "Renamed"}
    assert (await c.put(f"{LAYERS}/{lid}", json=meta, headers=csrf(c))).json()["feature_count"] == 3
    r = await c.put(f"{LAYERS}/{lid}", json=layer([feature(1, 1)]), headers=csrf(c))
    assert r.json()["feature_count"] == 1
    assert (await c.delete(f"{LAYERS}/{lid}", headers=csrf(c))).status_code == 204
    assert await audit_actions(pg_url, lid) == [
        "gis_layer_created",
        "gis_layer_updated",
        "gis_layer_updated",
        "gis_layer_deleted",
    ]
    assert (await sql(pg_url, "SELECT count(*) FROM gis_features WHERE layer_id = :l", l=lid)) == [
        (0,)
    ]


@pytest.mark.parametrize(
    ("body", "message"),
    [
        (layer([feature(181, 0)]), "WGS84"),
        (
            layer(
                [
                    {
                        "type": "Feature",
                        "properties": {},
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[[0, 0], [1, 0], [1, 1], [0, 1]]],
                        },
                    }
                ]
            ),
            "closed",
        ),
        (
            layer(
                [
                    {
                        "type": "Feature",
                        "properties": {},
                        "geometry": {
                            "type": "Polygon",
                            "coordinates": [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]],
                        },
                    }
                ]
            ),
            "invalid",
        ),
        (layer([feature(0, 0)] * 5001), "5000 features"),
        (layer([], kind="arcgis_mapserver", geojson=None), "service_url"),
        (layer([], service_url="https://x.test/MapServer"), "service_url"),
        (
            layer(
                [],
                kind="arcgis_mapserver",
                geojson=None,
                service_url="http://gis.public.test/arcgis/rest/services/A/MapServer",
            ),
            "https",
        ),
    ],
    ids=[
        "bounds",
        "open-ring",
        "self-intersect",
        "too-many",
        "arcgis-no-url",
        "shp-with-url",
        "http",
    ],
)
async def test_layer_validation(sign_in: SignIn, body: dict[str, Any], message: str) -> None:
    c = await sign_in("gis_admin")
    r = await c.post(LAYERS, json=body, headers=csrf(c))
    assert r.status_code == 422 and message in r.text, r.text


async def test_layer_writes_need_gis_manage(sign_in: SignIn) -> None:
    c = await sign_in("dispatcher")
    assert (await c.post(LAYERS, json=layer([]), headers=csrf(c))).status_code == 403
    assert (await c.get(LAYERS)).status_code == 200


# --- basemaps ---


def basemap(**over: Any) -> dict[str, Any]:
    return {
        "label": "OSM",
        "kind": "xyz",
        "url": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        "theme": "light",
        **over,
    }


async def test_one_default_per_theme_switches_atomically(
    sign_in: SignIn, pg_url: str, redis_url: str
) -> None:
    c = await sign_in("gis_admin")
    theme = "light"
    first = (
        await c.post(BASEMAPS, json=basemap(is_default=True, theme=theme), headers=csrf(c))
    ).json()
    dark = (
        await c.post(BASEMAPS, json=basemap(is_default=True, theme="dark"), headers=csrf(c))
    ).json()
    async with published(redis_url) as messages:
        r = await c.post(
            BASEMAPS, json=basemap(label="Esri", is_default=True, theme=theme), headers=csrf(c)
        )
    assert r.status_code == 201, r.text
    second = r.json()
    defaults = {
        b["id"]
        for b in (await c.get(BASEMAPS, params={"limit": 200})).json()["items"]
        if b["is_default"]
    }
    assert second["id"] in defaults and dark["id"] in defaults and first["id"] not in defaults
    assert await audit_actions(pg_url, first["id"]) == ["basemap_created", "basemap_updated"]
    assert {(m["id"], m["action"]) for m in messages} == {
        (second["id"], "created"),
        (first["id"], "updated"),
    }
    # Switching back by update.
    r = await c.put(
        f"{BASEMAPS}/{first['id']}", json=basemap(is_default=True, theme=theme), headers=csrf(c)
    )
    assert r.json()["is_default"] is True
    assert (await c.get(f"{BASEMAPS}/{second['id']}")).json()["is_default"] is False
    assert (await c.delete(f"{BASEMAPS}/{second['id']}", headers=csrf(c))).status_code == 204
    assert await audit_actions(pg_url, second["id"]) == [
        "basemap_created",
        "basemap_updated",
        "basemap_deleted",
    ]


async def test_theme_default_keeps_the_any_default_as_fallback(
    sign_in: SignIn, pg_url: str
) -> None:
    c = await sign_in("gis_admin")
    await sql(pg_url, "UPDATE basemaps SET is_default = false")  # earlier tests share the DB

    async def add(theme: str | None) -> str:
        r = await c.post(BASEMAPS, json=basemap(is_default=True, theme=theme), headers=csrf(c))
        assert r.status_code == 201, r.text
        return str(r.json()["id"])

    async def default(basemap_id: str) -> bool:
        return bool((await c.get(f"{BASEMAPS}/{basemap_id}")).json()["is_default"])

    osm = await add(None)  # "any": the light theme falls back to it
    dark = await add("dark")
    assert [await default(i) for i in (osm, dark)] == [True, True]
    dark2 = await add("dark")  # only the same theme steps down
    assert [await default(i) for i in (osm, dark, dark2)] == [True, False, True]
    await sql(pg_url, "UPDATE basemaps SET is_default = false")  # leave the shared DB clean


async def test_db_refuses_two_defaults_per_theme(pg_url: str) -> None:
    insert = (
        "INSERT INTO basemaps (label, kind, url, is_default, theme)"
        " VALUES ('x', 'xyz', 'u', true, NULL)"
    )
    await sql(pg_url, insert)
    with pytest.raises(Exception, match="uq_basemaps_default_theme"):
        await sql(pg_url, insert)
    await sql(pg_url, "DELETE FROM basemaps WHERE theme IS NULL")


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({"url": "http://tile.openstreetmap.org/{z}/{x}/{y}.png"}, "https"),
        ({"url": "https://tile.openstreetmap.org/{z}/{x}.png"}, "{z}, {x} and {y}"),
        ({"url": "https://user:pw@tiles.test/{z}/{x}/{y}"}, "credentials"),
        ({"url": "javascript:alert(1)//{z}{x}{y}"}, "http(s)"),
        ({"url": "https://tiles.test/{z}/{x}/{y} x"}, "http(s)"),
        (
            {
                "kind": "arcgis_mapserver",
                "url": "https://gis.test/arcgis/rest/services/A/FeatureServer",
            },
            "MapServer",
        ),
        ({"theme": "sepia"}, "theme"),
    ],
)
async def test_basemap_url_rules(sign_in: SignIn, over: dict[str, Any], message: str) -> None:
    c = await sign_in("gis_admin")
    r = await c.post(BASEMAPS, json=basemap(**over), headers=csrf(c))
    assert r.status_code == 422 and message in r.text, r.text


async def test_http_basemap_allowed_for_internal_allowlist(sign_in: SignIn) -> None:
    c = await sign_in("gis_admin")
    c.app.state.egress = EgressSettings(internal_allowlist="gis.corp.internal:6080")  # type: ignore[arg-type,attr-defined]
    url = "http://gis.corp.internal:6080/arcgis/rest/services/Base/MapServer"
    r = await c.post(BASEMAPS, json=basemap(kind="arcgis_mapserver", url=url), headers=csrf(c))
    assert r.status_code == 201, r.text
    wrong_port = url.replace(":6080", ":8080")
    r = await c.post(
        BASEMAPS, json=basemap(kind="arcgis_mapserver", url=wrong_port), headers=csrf(c)
    )
    assert r.status_code == 422


async def test_basemap_writes_need_gis_manage(sign_in: SignIn) -> None:
    c = await sign_in("viewer")
    assert (await c.post(BASEMAPS, json=basemap(), headers=csrf(c))).status_code == 403
    assert (await c.get(BASEMAPS)).status_code == 200
