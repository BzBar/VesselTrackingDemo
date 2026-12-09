"""Schema, migrations and dev seed against a real PostGIS (testcontainers). Needs Docker."""

import asyncio
import uuid
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import Row, make_url, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from testcontainers.community.postgres import PostgresContainer
from vtc_api.db import seed
from vtc_api.db.__main__ import main as alembic_cli
from vtc_api.db.maintenance import purge_expired_alerts

pytestmark = pytest.mark.integration
IMAGE = "postgis/postgis:16-3.5"  # same as infra/compose/compose.yml
TABLES = {
    "users", "roles", "user_roles", "audit_log", "assets", "data_sources", "geofences",
    "alerts", "gis_layers", "gis_features", "basemaps", "bookmarks", "facilities",
}  # fmt: skip
APP_PASSWORD = "app-role-test-pw"  # runtime role vtc_app (migration 0002)


def as_app(url: str) -> str:
    """Same database, logged in as the runtime role."""
    u = make_url(url).set(username="vtc_app", password=APP_PASSWORD)
    return u.render_as_string(hide_password=False)


def query(url: str, sql: str, **params: Any) -> list[Row[Any]]:
    async def run() -> list[Row[Any]]:
        engine = create_async_engine(url, isolation_level="AUTOCOMMIT")  # CREATE DATABASE
        try:
            async with engine.connect() as conn:
                result = await conn.execute(text(sql), params)
                return list(result.all()) if result.returns_rows else []
        finally:
            await engine.dispose()

    return asyncio.run(run())


@pytest.fixture(scope="module")
def server_url() -> Iterator[str]:
    # postgis/postgis publishes amd64 only; arm64 hosts run it emulated.
    container = PostgresContainer(IMAGE, driver="asyncpg").with_kwargs(platform="linux/amd64")
    with container as pg:
        yield pg.get_connection_url()


@pytest.fixture
def db_url(server_url: str, monkeypatch: pytest.MonkeyPatch) -> str:
    """A fresh empty database per test; DATABASE_URL points at it."""
    name = f"t_{uuid.uuid4().hex[:12]}"
    base = server_url.rsplit("/", 1)[0]
    query(f"{base}/postgres", f"CREATE DATABASE {name}")
    url = f"{base}/{name}"
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("VTC_APP_DB_PASSWORD", APP_PASSWORD)
    monkeypatch.delenv("APP_PROFILE", raising=False)
    return url


@pytest.fixture
def migrated(db_url: str) -> str:
    alembic_cli(["upgrade", "head"])
    return db_url


def purge(url: str) -> int:
    async def run() -> int:
        engine = create_async_engine(url)
        try:
            async with AsyncSession(engine) as session:
                return await purge_expired_alerts(session)
        finally:
            await engine.dispose()

    return asyncio.run(run())


def tables(url: str) -> set[str]:
    rows = query(url, "SELECT tablename FROM pg_tables WHERE schemaname = 'public'")
    return {r[0] for r in rows} - {"spatial_ref_sys", "alembic_version"}


def test_upgrade_on_empty_db_creates_all_tables_and_is_idempotent(migrated: str) -> None:
    assert tables(migrated) == TABLES
    alembic_cli(["upgrade", "head"])
    assert tables(migrated) == TABLES
    assert "positions" not in tables(migrated)  # SPEC §5.4: no track history
    alembic_cli(["check"])  # models and migrations agree (no pending autogenerate diff)


def test_downgrade_drops_everything_then_upgrade_restores(migrated: str) -> None:
    alembic_cli(["downgrade", "base"])
    assert tables(migrated) == set()
    assert query(migrated, "SELECT to_regproc('purge_expired_alerts')")[0][0] is None
    alembic_cli(["upgrade", "head"])
    assert tables(migrated) == TABLES


def test_migration_seeds_the_four_roles(migrated: str) -> None:
    keys = {r[0] for r in query(migrated, "SELECT key FROM roles")}
    assert keys == {"viewer", "dispatcher", "gis_admin", "system_admin"}


def test_duplicate_asset_identifier_in_same_domain_is_rejected(migrated: str) -> None:
    insert = "INSERT INTO assets (domain, identifier) VALUES (:d, '567000001')"
    query(migrated, insert, d="vessel")
    query(migrated, insert, d="helicopter")  # same identifier, other domain: allowed
    with pytest.raises(IntegrityError):
        query(migrated, insert, d="vessel")


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO assets (domain, identifier) VALUES ('submarine', 'x')",
        "INSERT INTO basemaps (label, kind, url) VALUES ('b', 'wms', 'https://t')",
        "INSERT INTO data_sources (alias, adapter_kind, domain, secret_enc)"
        " VALUES ('a', 'simulator', 'vessel', 'plaintext-password'::bytea)",
        "INSERT INTO geofences (name, geom, source, rule_type, target_mode, severity, color)"
        " VALUES ('g', ST_GeogFromText('POINT(100 10)'), 'drawn', 'entry_exit', 'all',"
        " 'urgent', '#FF0000')",
    ],
    ids=["asset-domain", "basemap-kind", "plaintext-secret", "severity"],
)
def test_invalid_enum_or_plaintext_secret_is_rejected(migrated: str, sql: str) -> None:
    with pytest.raises(IntegrityError):
        query(migrated, sql)


def test_audit_log_is_append_only(migrated: str) -> None:
    query(migrated, "INSERT INTO audit_log (action, entity) VALUES ('login', 'user')")
    with pytest.raises(DBAPIError, match="append-only"):
        query(migrated, "UPDATE audit_log SET action = 'x'")
    with pytest.raises(DBAPIError, match="append-only"):
        query(migrated, "DELETE FROM audit_log")
    with pytest.raises(DBAPIError, match="append-only"):
        query(migrated, "TRUNCATE audit_log")
    assert query(migrated, "SELECT count(*) FROM audit_log")[0][0] == 1


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE audit_log SET action = 'x'",
        "DELETE FROM audit_log",
        "TRUNCATE audit_log",
        "ALTER TABLE audit_log DISABLE TRIGGER audit_log_append_only",
        "DROP TRIGGER audit_log_append_only ON audit_log",
        "DROP TABLE audit_log",
        "CREATE TABLE x (id int)",
        "ALTER TABLE users ADD COLUMN x int",
    ],
)
def test_runtime_role_cannot_touch_audit_rows_or_ddl(migrated: str, sql: str) -> None:
    app = as_app(migrated)
    query(app, "INSERT INTO audit_log (action, entity) VALUES ('login', 'user')")
    with pytest.raises(DBAPIError, match="permission denied|must be (the )?owner"):
        query(app, sql)
    assert query(app, "SELECT count(*) FROM audit_log")[0][0] == 1


def test_runtime_role_has_dml_on_other_tables(migrated: str) -> None:
    app = as_app(migrated)
    query(app, "INSERT INTO assets (domain, identifier) VALUES ('vessel', '1')")
    query(app, "UPDATE assets SET name = 'n'")
    query(app, "DELETE FROM assets")
    query(app, "SELECT purge_expired_alerts()")
    with pytest.raises(DBAPIError, match="permission denied"):
        query(app, "SELECT * FROM alembic_version")


def test_downgrade_0002_removes_grants_and_column_then_upgrade_restores(migrated: str) -> None:
    alembic_cli(["downgrade", "0001"])
    with pytest.raises(DBAPIError, match="permission denied"):
        query(as_app(migrated), "SELECT 1 FROM users")
    cols = "SELECT column_name FROM information_schema.columns WHERE table_name = 'audit_log'"
    assert "user_agent" not in {r[0] for r in query(migrated, cols)}
    alembic_cli(["upgrade", "head"])
    assert "user_agent" in {r[0] for r in query(migrated, cols)}
    query(as_app(migrated), "SELECT 1 FROM users")
    alembic_cli(["check"])


def test_purge_expired_alerts_deletes_only_resolved_older_than_one_year(migrated: str) -> None:
    insert = (
        "INSERT INTO alerts (rule_type, severity, reason, geom, opened_at, status, resolved_at)"
        " VALUES ('entry_exit', 'info', :reason, ST_GeogFromText('POINT(100 10)'),"
        " now() - interval '3 years', :status, now() - CAST(:age AS interval))"
    )
    query(migrated, insert, reason="old resolved", status="resolved", age=timedelta(days=396))
    query(migrated, insert, reason="recent resolved", status="resolved", age=timedelta(days=335))
    query(
        migrated,
        "INSERT INTO alerts (rule_type, severity, reason, geom, opened_at)"
        " VALUES ('entry_exit', 'info', 'old open', ST_GeogFromText('POINT(100 10)'),"
        " now() - interval '3 years')",
    )
    assert purge(migrated) == 1
    assert purge(migrated) == 0  # committed: second run finds nothing
    left = {r[0] for r in query(migrated, "SELECT reason FROM alerts")}
    assert left == {"recent resolved", "old open"}


def test_seed_is_idempotent_and_facilities_answer_bbox_query(migrated: str) -> None:
    seed.main()
    seed.main()
    counts = query(
        migrated,
        "SELECT (SELECT count(*) FROM facilities), (SELECT count(*) FROM geofences),"
        " (SELECT count(*) FROM bookmarks WHERE owner_id IS NULL),"
        " (SELECT count(*) FROM basemaps), (SELECT count(*) FROM users),"
        " (SELECT count(*) FROM data_sources WHERE adapter_kind = 'simulator' AND NOT enabled)",
    )[0]
    assert tuple(counts) == (10, 4, 4, 4, 0, 1)
    # Upper Gulf box (lon 100.5-101.2, lat 12.5-13.3): U-Tapao and Laem Chabang only.
    bbox = "ST_MakeEnvelope(100.5, 12.5, 101.2, 13.3, 4326)::geography"
    rows = query(
        migrated,
        f"SELECT name FROM facilities WHERE geom && {bbox} AND ST_Intersects(geom, {bbox})",
    )
    assert {r[0] for r in rows} == {"U-Tapao Aviation Hub", "Laem Chabang Deep Sea Port"}
    radius = query(migrated, "SELECT radius_nm FROM geofences WHERE name LIKE 'Erawan%'")
    assert radius[0][0] == 12


DEV_BASEMAPS = "SELECT label, kind, theme, is_default FROM basemaps ORDER BY label"


@pytest.mark.parametrize("profile", [None, "enterprise_test", "production"])
def test_basemap_seed_migration_skips_non_development(
    db_url: str, monkeypatch: pytest.MonkeyPatch, profile: str | None
) -> None:
    monkeypatch.delenv("APP_PROFILE", raising=False)
    if profile:
        monkeypatch.setenv("APP_PROFILE", profile)
    alembic_cli(["upgrade", "head"])
    assert query(db_url, DEV_BASEMAPS) == []


def test_basemap_seed_migration_runs_for_development_and_is_idempotent(
    db_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("APP_PROFILE", "development")
    alembic_cli(["upgrade", "head"])
    expected = [
        ("CARTO Dark", "xyz", "dark", True),
        ("CARTO Voyager", "xyz", "light", True),
        ("Esri Ocean", "arcgis_mapserver", None, False),
        ("OpenStreetMap", "xyz", None, False),
    ]
    assert [tuple(r) for r in query(db_url, DEV_BASEMAPS)] == expected
    alembic_cli(["downgrade", "0003"])  # data stays (dev-only rows, nothing to undo)
    alembic_cli(["upgrade", "head"])
    seed.main()
    assert [tuple(r) for r in query(db_url, DEV_BASEMAPS)] == expected


def test_seed_keeps_an_existing_default(migrated: str) -> None:
    query(
        migrated,
        "INSERT INTO basemaps (label, kind, url, is_default, theme)"
        " VALUES ('Own', 'xyz', 'https://t.test/{z}/{x}/{y}', true, 'light')",
    )
    seed.main()
    rows = query(migrated, "SELECT label FROM basemaps WHERE is_default ORDER BY label")
    assert [r[0] for r in rows] == ["CARTO Dark", "Own"]  # light already had one


def test_seed_refuses_production(migrated: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_PROFILE", "production")
    with pytest.raises(SystemExit, match="production"):
        seed.main()
    assert query(migrated, "SELECT count(*) FROM facilities")[0][0] == 0
