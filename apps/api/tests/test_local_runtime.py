"""Profile local runtime (DL-02) on SQLite + fakeredis, no Docker: schema init and seed, the
spatial routes (PostGIS stand-ins), alerts, retention purge, fakeredis Lua scripts, web app."""

import asyncio
import json
import os
import sqlite3
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from api_settings import make_settings
from sqlalchemy import delete, select, update
from test_auth import ME, client
from vtc_api import auth, local, weather
from vtc_api.app import create_app
from vtc_api.db.maintenance import purge_expired_alerts
from vtc_api.db.models import Alert, Basemap, Role
from vtc_api.local import (
    SchemaMismatch,
    init_schema,
    make_engine,
    make_redis,
    schema_version,
)
from vtc_api.settings import Settings

PATCH = {"app_profile": "local", "auth_mode": "none"}
SQUARE = [[10, 100], [10, 101], [11, 101], [11, 100], [10, 100]]  # [lat, lon] ring
BOW_TIE = [[10, 100], [11, 101], [11, 100], [10, 101], [10, 100]]  # self-intersecting
GEOFENCE = {
    "name": "Zone", "geometry": {"kind": "polygon", "rings": [SQUARE]}, "ruleType": "entry_exit",
    "severity": "warning", "color": "#00AAFF",
}  # fmt: skip


@pytest.fixture
def db_url(tmp_path: Path) -> str:
    return f"sqlite+aiosqlite:///{(tmp_path / 'vtc.db').as_posix()}"


@pytest.fixture
def settings(db_url: str) -> Settings:
    return make_settings(**PATCH, database_url=db_url, redis_url=f"fakeredis://{uuid.uuid4().hex}")


async def test_first_start_creates_schema_roles_and_seed_once(settings: Settings) -> None:
    async with client(create_app(settings)) as c:
        zones = (await c.get("/api/v1/geofences")).json()["items"]
        assert len(zones) == 4  # dev seed: the demo geofences, read back through ST_AsGeoJSON
        assert (await c.get("/api/v1/bookmarks")).json()
        basemaps = (await c.get("/api/v1/basemaps")).json()["items"]
        assert {b["theme"] for b in basemaps if b["is_default"]} == {"light", "dark"}
    async with client(create_app(settings)) as c:  # second start: nothing is added twice
        assert len((await c.get("/api/v1/geofences")).json()["items"]) == 4
    engine = make_engine(settings.database_url.get_secret_value())
    async with engine.connect() as conn:
        roles = (await conn.execute(select(Role.key))).scalars().all()
    await engine.dispose()
    assert sorted(roles) == ["dispatcher", "gis_admin", "system_admin", "viewer"]


async def make_v6_file(db_url: str, path: Path) -> None:
    """A file as DL-02/03 wrote it: no `aisstream` in the adapter_kind CHECK, user_version 6,
    holding a data source with an encrypted secret and a geofence."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        sql = (await conn.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE name = 'data_sources'"
        )).scalar_one()  # fmt: skip
        assert ", 'aisstream'" in sql
        await conn.exec_driver_sql("DROP TABLE data_sources")
        await conn.exec_driver_sql(sql.replace(", 'aisstream'", ""))
        await conn.exec_driver_sql(
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, secret_enc, config) "
            "VALUES ('11111111111111111111111111111111', 'old', 'custom_json', 'vessel', "
            "X'674141414141', '{}')"
        )
        await conn.exec_driver_sql(
            "INSERT INTO geofences (id, name, geom, source, rule_type, target_mode, severity, "
            "color)"
            " VALUES ('22222222222222222222222222222222', 'Zone', 'POLYGON((0 0,0 1,1 1,0 0))', "
            "'drawn', 'entry_exit', 'all', 'warning', '#00AAFF')"
        )
        await conn.exec_driver_sql("PRAGMA user_version = 6")
    await engine.dispose()
    assert path.exists()


async def test_an_older_file_is_upgraded_with_its_data_and_a_backup(
    db_url: str, tmp_path: Path
) -> None:
    path = tmp_path / "vtc.db"
    await make_v6_file(db_url, path)
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        version = (await conn.exec_driver_sql("PRAGMA user_version")).scalar_one()
        sources = (await conn.exec_driver_sql("SELECT alias, secret_enc FROM data_sources")).all()
        zones = (await conn.exec_driver_sql("SELECT name FROM geofences")).all()
        roles = (await conn.exec_driver_sql("SELECT count(*) FROM roles")).scalar_one()
        await conn.exec_driver_sql(  # the new CHECK accepts the new kind
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, config) "
            "VALUES ('33333333333333333333333333333333', 'ais', 'aisstream', 'vessel', '{}')"
        )
    await engine.dispose()
    assert version == schema_version() > 6
    assert [tuple(r) for r in sources] == [("old", b"gAAAAA")] and [tuple(r) for r in zones] == [
        ("Zone",)
    ]
    assert roles == 4
    assert (tmp_path / "vtc.db.bak-v6").exists() and not (tmp_path / "vtc.db.upgrade").exists()


async def test_a_v7_file_without_sims_json_or_the_refresh_column_is_upgraded(
    db_url: str, tmp_path: Path
) -> None:
    """DL-05: kind sims_json in the CHECK and the nullable oauth_refresh_enc column (no default
    needed: NULL), rows and the encrypted secret kept."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        sql = (await conn.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE name = 'data_sources'"
        )).scalar_one()  # fmt: skip
        old = sql.replace(", 'sims_json'", "").replace("oauth_refresh_enc BLOB, ", "")
        assert old != sql and "oauth_refresh_enc" not in old
        await conn.exec_driver_sql("DROP TABLE data_sources")
        await conn.exec_driver_sql(old)
        await conn.exec_driver_sql(
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, secret_enc, config) "
            "VALUES ('11111111111111111111111111111111', 'old', 'aisstream', 'vessel', "
            "X'674141414141', '{}')"
        )
        await conn.exec_driver_sql("PRAGMA user_version = 7")
    await engine.dispose()
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        rows = (await conn.exec_driver_sql(
            "SELECT alias, secret_enc, oauth_refresh_enc FROM data_sources WHERE alias = 'old'"
        )).all()  # fmt: skip
        await conn.exec_driver_sql(
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, config) "
            "VALUES ('33333333333333333333333333333333', 'sims', 'sims_json', 'vessel', '{}')"
        )
    await engine.dispose()
    assert [tuple(r) for r in rows] == [("old", b"gAAAAA", None)]
    assert (tmp_path / "vtc.db.bak-v7").exists()


async def test_a_v10_file_without_base_station_health_is_upgraded(
    db_url: str, tmp_path: Path
) -> None:
    """DL-11: kind base_station_health in the CHECK (no new column), rows kept."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        sql = (await conn.exec_driver_sql(
            "SELECT sql FROM sqlite_master WHERE name = 'data_sources'"
        )).scalar_one()  # fmt: skip
        old = sql.replace(", 'base_station_health'", "")
        assert old != sql
        await conn.exec_driver_sql("DROP TABLE data_sources")
        await conn.exec_driver_sql(old)
        await conn.exec_driver_sql(
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, config) "
            "VALUES ('11111111111111111111111111111111', 'old', 'sims_json', 'vessel', '{}')"
        )
        await conn.exec_driver_sql("PRAGMA user_version = 10")
    await engine.dispose()
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        version = (await conn.exec_driver_sql("PRAGMA user_version")).scalar_one()
        rows = (await conn.exec_driver_sql("SELECT alias FROM data_sources")).all()
        await conn.exec_driver_sql(
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, config) "
            "VALUES ('33333333333333333333333333333333', 'bs', 'base_station_health', "
            "'vessel', '{}')"
        )
    await engine.dispose()
    assert version == schema_version() == 14 and [tuple(r) for r in rows] == [("old",)]
    assert (tmp_path / "vtc.db.bak-v10").exists()


async def test_a_v11_file_without_fleets_is_upgraded(db_url: str, tmp_path: Path) -> None:
    """DL-12: the `fleets` table is new; rows of other tables stay."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        await conn.exec_driver_sql("DROP TABLE fleets")
        await conn.exec_driver_sql(
            "INSERT INTO data_sources (id, alias, adapter_kind, domain, config) "
            "VALUES ('11111111111111111111111111111111', 'old', 'sims_json', 'vessel', '{}')"
        )
        await conn.exec_driver_sql("PRAGMA user_version = 11")
    await engine.dispose()
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        version = (await conn.exec_driver_sql("PRAGMA user_version")).scalar_one()
        rows = (await conn.exec_driver_sql("SELECT alias FROM data_sources")).all()
        fleets = (await conn.exec_driver_sql("SELECT count(*) FROM fleets")).scalar_one()
    await engine.dispose()
    assert version == schema_version() == 14 and [tuple(r) for r in rows] == [("old",)]
    assert fleets == 0 and (tmp_path / "vtc.db.bak-v11").exists()


async def test_a_failed_upgrade_leaves_the_file_and_names_the_backup(
    db_url: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "vtc.db"
    await make_v6_file(db_url, path)

    def boom(old: Path, new: Path) -> None:
        raise sqlite3.OperationalError("disk full")

    monkeypatch.setattr(local, "_copy_rows", boom)
    engine = make_engine(db_url)
    with pytest.raises(SchemaMismatch, match=r"unchanged.*vtc\.db\.bak-v6"):
        await init_schema(engine)
    async with engine.begin() as conn:
        assert (await conn.exec_driver_sql("PRAGMA user_version")).scalar_one() == 6
        assert (await conn.exec_driver_sql("SELECT count(*) FROM data_sources")).scalar_one() == 1
    await engine.dispose()
    assert (tmp_path / "vtc.db.bak-v6").exists() and not (tmp_path / "vtc.db.upgrade").exists()


async def test_only_the_last_three_backups_are_kept(db_url: str, tmp_path: Path) -> None:
    await make_v6_file(db_url, tmp_path / "vtc.db")
    for v in (1, 2, 3):
        old = tmp_path / f"vtc.db.bak-v{v}"
        old.write_bytes(b"x")
        os.utime(old, (v, v))
    engine = make_engine(db_url)
    await init_schema(engine)
    await engine.dispose()
    assert sorted(p.name for p in tmp_path.glob("vtc.db.bak-v*")) == [
        "vtc.db.bak-v2", "vtc.db.bak-v3", "vtc.db.bak-v6",
    ]  # fmt: skip


async def test_a_newer_file_is_refused(db_url: str) -> None:
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        await conn.exec_driver_sql("PRAGMA user_version = 99")
    with pytest.raises(SchemaMismatch, match="newer than this app"):
        await init_schema(engine)
    await engine.dispose()


async def test_geofence_crud_validates_polygons_and_roundtrips_geometry(settings: Settings) -> None:
    async with client(create_app(settings)) as c:
        bad = await c.post("/api/v1/geofences", json=GEOFENCE | {
            "geometry": {"kind": "polygon", "rings": [BOW_TIE]}})  # fmt: skip
        assert bad.status_code == 422 and "invalid polygon" in bad.text
        made = await c.post("/api/v1/geofences", json=GEOFENCE)
        assert made.status_code == 201
        zone = made.json()
        assert zone["geometry"]["rings"][0][0] == [10, 100]
        circle = {"kind": "circle", "center": [12.5, 101.5], "radiusNm": 3}
        put = await c.put(f"/api/v1/geofences/{zone['id']}", json=GEOFENCE | {"geometry": circle})
        assert put.status_code == 200 and put.json()["geometry"]["center"] == [12.5, 101.5]
        assert (await c.delete(f"/api/v1/geofences/{zone['id']}")).status_code == 204


async def test_geofence_style_defaults_roundtrips_and_is_validated(settings: Settings) -> None:
    default = {"fill": True, "fillOpacity": 0.15, "weight": 2, "dash": "solid"}
    mine = {"fill": False, "fillOpacity": 0.6, "weight": 6, "dash": "dotted"}
    async with client(create_app(settings)) as c:
        zone = (await c.post("/api/v1/geofences", json=GEOFENCE)).json()
        assert zone["style"] == default  # old clients omit it
        put = await c.put(f"/api/v1/geofences/{zone['id']}", json=GEOFENCE | {"style": mine})
        assert put.status_code == 200 and put.json()["style"] == mine
        assert (await c.get(f"/api/v1/geofences/{zone['id']}")).json()["style"] == mine
        for bad in (
            {**mine, "weight": 7}, {**mine, "weight": 0}, {**mine, "weight": 2.5},
            {**mine, "fillOpacity": 0.61}, {**mine, "fillOpacity": -0.1},
            {**mine, "dash": "wavy"}, {**mine, "extra": 1}, {**mine, "fill": "maybe"},
        ):  # fmt: skip
            r = await c.post("/api/v1/geofences", json=GEOFENCE | {"style": bad})
            assert r.status_code == 422, bad


async def test_a_v13_file_gets_the_default_geofence_style(db_url: str, tmp_path: Path) -> None:
    """DL-17: `geofences.style` is new; existing rows get the default."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        await conn.exec_driver_sql(
            "INSERT INTO geofences (id, name, geom, source, rule_type, target_mode, severity,"
            " color) VALUES ('11111111111111111111111111111111', 'old', 'SRID=4326;POINT(1 1)',"
            " 'drawn', 'entry_exit', 'all', 'warning', '#06B6D4')"
        )
        await conn.exec_driver_sql("ALTER TABLE geofences DROP COLUMN style")
        await conn.exec_driver_sql("PRAGMA user_version = 13")
    await engine.dispose()
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        version = (await conn.exec_driver_sql("PRAGMA user_version")).scalar_one()
        style = (await conn.exec_driver_sql("SELECT style FROM geofences")).scalar_one()
    await engine.dispose()
    assert version == schema_version() == 14
    assert json.loads(style) == {"fill": True, "fillOpacity": 0.15, "weight": 2, "dash": "solid"}
    assert (tmp_path / "vtc.db.bak-v13").exists()


async def test_gis_layer_features_are_stored_and_filtered_by_bbox(settings: Settings) -> None:
    def feature(lon: float, lat: float) -> dict[str, Any]:
        return {
            "type": "Feature", "properties": {"n": lon},
            "geometry": {"type": "Point", "coordinates": [lon, lat]},
        }  # fmt: skip

    layer = {
        "name": "Pins", "kind": "shapefile",
        "geojson": {"type": "FeatureCollection", "features": [feature(100, 10), feature(50, 5)]},
    }  # fmt: skip
    async with client(create_app(settings)) as c:
        made = await c.post("/api/v1/gis/layers", json=layer)
        assert made.status_code == 201 and made.json()["feature_count"] == 2
        url = f"/api/v1/gis/layers/{made.json()['id']}/features"
        everything = (await c.get(url)).json()["geojson"]["features"]
        assert len(everything) == 2
        inside = (await c.get(url, params={"bbox": "99,9,101,11"})).json()["geojson"]["features"]
        assert [f["properties"]["n"] for f in inside] == [100]


async def test_alerts_list_ack_and_purge(settings: Settings) -> None:
    old = datetime.now(UTC) - timedelta(days=400)
    async with client(create_app(settings)) as c:
        async with c.app.state.db() as db:
            fresh = Alert(
                rule_type="exclusion_breach", severity="critical", reason="r",
                geom="SRID=4326;POINT(100.5 10.5)", dedupe_key="k1",
            )  # fmt: skip
            gone = Alert(
                rule_type="exclusion_breach", severity="info", reason="old", status="resolved",
                geom="SRID=4326;POINT(1 2)", opened_at=old, resolved_at=old, dedupe_key="k2",
            )  # fmt: skip
            db.add_all([fresh, gone])
            await db.commit()
            alert_id = fresh.id
        items = (await c.get("/api/v1/alerts")).json()["items"]
        assert {(a["lat"], a["lon"]) for a in items} == {(10.5, 100.5), (2, 1)}
        ack = await c.post(f"/api/v1/alerts/{alert_id}/ack")
        assert ack.status_code == 200 and ack.json()["status"] == "acknowledged"
        async with c.app.state.db() as db:
            assert await purge_expired_alerts(db) == 1  # only the one resolved > 1 year ago
            assert len((await db.scalars(select(Alert))).all()) == 1


async def test_the_lua_scripts_run_on_fakeredis() -> None:
    redis = make_redis(f"fakeredis://{uuid.uuid4().hex}", decode_responses=True)
    s = make_settings(**PATCH, login_ip_max_failures=2)
    keys = ("ip", "acct", "lock")
    assert [await auth.reserve_attempt(redis, s, *keys) for _ in range(3)][:2] == [0, 0]
    assert await auth.reserve_attempt(redis, s, *keys) > 0  # 3rd from this IP: refused
    await redis.eval(auth.REFUND_IP, 1, "ip")
    await redis.set("lock2", "tok")
    assert await redis.eval(weather.RELEASE, 1, "lock2", "other") is None
    assert await redis.eval(weather.RELEASE, 1, "lock2", "tok") == 1
    await redis.aclose()


async def test_two_clients_of_one_url_share_pubsub() -> None:
    url = f"fakeredis://{uuid.uuid4().hex}"
    a, b = make_redis(url, decode_responses=True), make_redis(url, decode_responses=True)
    async with b.pubsub(ignore_subscribe_messages=True) as ps:
        await ps.subscribe("c")

        async def first() -> Any:
            async for message in ps.listen():
                return message

        got = asyncio.create_task(first())
        await asyncio.sleep(0.1)  # the subscription is live once listen() has read its reply
        await a.publish("c", "hi")
        assert (await asyncio.wait_for(got, 2))["data"] == "hi"


async def test_web_app_is_served_with_spa_fallback_and_strict_api(
    settings: Settings, tmp_path: Path
) -> None:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>app</html>")
    (dist / "assets" / "a.js").write_text("js")
    (tmp_path / "secret.txt").write_text("nope")
    app = create_app(settings.model_copy(update={"web_dist_dir": dist}))
    async with client(app, "https://vtc.test") as c:
        assert (await c.get("/")).text == "<html>app</html>"
        assert (await c.get("/map/route")).text == "<html>app</html>"  # client-side route
        assert (await c.get("/assets/a.js")).text == "js"
        assert (await c.get("/../secret.txt")).text == "<html>app</html>"
        assert "blob:" in (await c.get("/")).headers["content-security-policy"]
        nope = await c.get("/api/v1/nothing")
        assert nope.status_code == 404 and nope.json()["error"]["code"] == "not_found"
        assert nope.headers["content-security-policy"].startswith("default-src 'self'; frame")
        assert (await c.get(ME)).status_code == 200


async def test_an_old_local_file_swaps_the_carto_defaults_for_keyless_ones(
    settings: Settings,
) -> None:
    from vtc_api.db.seed import seed_id

    async with client(create_app(settings)):
        pass
    engine = make_engine(settings.database_url.get_secret_value())
    async with (
        engine.begin() as conn
    ):  # a file seeded before DL-03: Esri rows absent, CARTO default
        await conn.execute(
            delete(Basemap).where(Basemap.id.in_([seed_id("esri_light"), seed_id("esri_dark")]))
        )
        await conn.execute(
            update(Basemap)
            .where(Basemap.id.in_([seed_id("carto_voyager"), seed_id("carto_dark")]))
            .values(is_default=True)
        )
    await engine.dispose()
    async with client(create_app(settings)) as c:
        defaults = {
            b["label"] for b in (await c.get("/api/v1/basemaps")).json()["items"] if b["is_default"]
        }
    assert defaults == {"Esri World Light Gray", "Esri World Dark Gray"}


async def test_a_v9_file_drops_the_old_vessel_types_and_seeds_the_rules(
    db_url: str, tmp_path: Path
) -> None:
    """DL-09: `vessel_types` (DL-06) is gone, `vessel_type_rules` holds the ten defaults, other
    rows are kept."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    async with engine.begin() as conn:
        await conn.exec_driver_sql("DROP TABLE vessel_type_rules")
        await conn.exec_driver_sql(
            "CREATE TABLE vessel_types (code SMALLINT PRIMARY KEY, description_en TEXT NOT NULL)"
        )
        await conn.exec_driver_sql("INSERT INTO vessel_types VALUES (70, 'Cargo Ship')")
        await conn.exec_driver_sql(
            "INSERT INTO geofences (id, name, geom, source, rule_type, target_mode, severity, "
            "color) VALUES ('22222222222222222222222222222222', 'Zone', "
            "'POLYGON((0 0,0 1,1 1,0 0))', 'drawn', 'entry_exit', 'all', 'warning', '#00AAFF')"
        )
        await conn.exec_driver_sql("PRAGMA user_version = 9")
    await engine.dispose()
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        rows = (await conn.exec_driver_sql(
            "SELECT name, ranges, symbol, position FROM vessel_type_rules ORDER BY position"
        )).all()  # fmt: skip
        old = (await conn.exec_driver_sql(
            "SELECT name FROM sqlite_master WHERE name = 'vessel_types'"
        )).all()  # fmt: skip
        zones = (await conn.exec_driver_sql("SELECT name FROM geofences")).all()
    await engine.dispose()
    assert [r[0] for r in rows][:2] == ["Fishing", "Tug/Towing"] and len(rows) == 10
    assert tuple(rows[1])[1:] == ("[[31, 32], [52, 52]]", "ship", 1)
    assert old == [] and [tuple(z) for z in zones] == [("Zone",)]
    assert (tmp_path / "vtc.db.bak-v9").exists()


async def test_a_v12_file_with_legacy_geofence_targets_is_converted(
    db_url: str, tmp_path: Path
) -> None:
    """DL-14: free-text by_group / by_type (and non-MMSI asset lists) become paused `all` rules."""
    engine = make_engine(db_url)
    assert await init_schema(engine) is True
    rows = [
        ("a", "by_group", '["Third-Party Transit"]'),
        ("b", "by_type", '["PSV"]'),
        ("c", "by_asset_list", '["vessel:567000001"]'),
        ("d", "by_asset_list", '["567000001"]'),
        ("e", "all", "[]"),
    ]
    async with engine.begin() as conn:
        for name, mode, values in rows:
            await conn.exec_driver_sql(
                "INSERT INTO geofences (id, name, geom, source, rule_type, target_mode, "
                "target_values, severity, color) VALUES (?, ?, 'POLYGON((0 0,0 1,1 1,0 0))', "
                "'drawn', 'entry_exit', ?, ?, 'warning', '#00AAFF')",
                (name * 32, name, mode, values),
            )
        await conn.exec_driver_sql("PRAGMA user_version = 12")
    await engine.dispose()
    engine = make_engine(db_url)
    assert await init_schema(engine) is False
    async with engine.begin() as conn:
        got = (await conn.exec_driver_sql(
            "SELECT name, target_mode, target_values, enabled, description FROM geofences "
            "ORDER BY name"
        )).all()  # fmt: skip
    await engine.dispose()
    assert [tuple(r)[:4] for r in got] == [
        ("a", "all", "[]", 0),
        ("b", "all", "[]", 0),
        ("c", "all", "[]", 0),
        ("d", "by_asset_list", '["567000001"]', 1),
        ("e", "all", "[]", 1),
    ]
    assert (
        "Paused" in got[0].description
        and got[3].description == ""
        and (tmp_path / "vtc.db.bak-v12").exists()
    )
