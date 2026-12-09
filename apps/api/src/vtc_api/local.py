"""Backends for APP_PROFILE=local (DL-02): SQLite instead of PostgreSQL, fakeredis instead of Redis.

Both are chosen by URL scheme (`sqlite+aiosqlite://`, `fakeredis://`), so every other module keeps
one code path: it asks `make_engine` / `make_redis` and gets the real thing for the real schemes.
Everything here is single-process by design: the worker runs inside the API process and shares
the one in-memory Redis (`FakeServer`) with it. Data in that store is ephemeral.
"""

import json
import re
import shutil
import sqlite3
from pathlib import Path
from typing import Any

import shapely
from alembic.config import Config
from alembic.script import ScriptDirectory
from redis.asyncio import Redis
from shapely import geometry
from sqlalchemy import event, insert, inspect
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from vtc_api.db.models import ROLES, Base, Role
from vtc_api.db.vessel_type_defaults import default_rows
from vtc_api.settings import FAKEREDIS_SCHEME, SQLITE_SCHEME

_servers: dict[str, Any] = {}  # one in-memory Redis per URL, shared by every client of that URL


class SchemaMismatch(RuntimeError):
    """The SQLite file is newer than this version, or its upgrade failed."""


def make_redis(url: str, **kwargs: Any) -> Redis:
    """redis-py client; `fakeredis://name` = the in-process store (pub/sub and Lua included)."""
    if not url.startswith(FAKEREDIS_SCHEME):
        return Redis.from_url(url, **kwargs)
    from fakeredis import FakeServer  # imported lazily: only profile local needs it
    from fakeredis.aioredis import FakeRedis

    server = _servers.setdefault(url, FakeServer())
    return FakeRedis(server=server, decode_responses=kwargs.get("decode_responses", False))


def _wkt_json(wkt: str | None, _digits: int = 9) -> str | None:
    return None if wkt is None else json.dumps(geometry.mapping(shapely.from_wkt(wkt)))


def _is_valid(wkt: str | None) -> int | None:
    return None if wkt is None else int(shapely.is_valid(shapely.from_wkt(wkt)))


def _envelope(x0: float, y0: float, x1: float, y1: float, _srid: int = 4326) -> str:
    return shapely.box(x0, y0, x1, y1).wkt


def _intersects(a: str | None, b: str | None) -> int | None:
    if a is None or b is None:
        return None
    return int(shapely.intersects(shapely.from_wkt(a), shapely.from_wkt(b)))


def _coord(index: int) -> Any:
    def coord(wkt: str | None) -> float | None:
        return None if wkt is None else float(shapely.from_wkt(wkt).coords[0][index])

    return coord


# The PostGIS functions the routes call, on WKT text. geoalchemy2 renders ST_AsGeoJSON as AsGeoJSON.
SQL_FUNCTIONS: tuple[tuple[str, int, Any], ...] = (
    ("AsGeoJSON", 1, _wkt_json), ("AsGeoJSON", 2, _wkt_json), ("ST_IsValid", 1, _is_valid),
    ("ST_MakeEnvelope", 5, _envelope), ("ST_Intersects", 2, _intersects),
    ("ST_X", 1, _coord(0)), ("ST_Y", 1, _coord(1)),  # points only
)  # fmt: skip


def _on_connect(dbapi_conn: Any, _record: Any) -> None:
    for name, args, fn in SQL_FUNCTIONS:
        dbapi_conn.create_function(name, args, fn, deterministic=True)
    cursor = dbapi_conn.cursor()
    cursor.execute("PRAGMA foreign_keys = ON")  # ON DELETE SET NULL / CASCADE
    cursor.execute("PRAGMA journal_mode = WAL")
    cursor.execute("PRAGMA busy_timeout = 15000")
    cursor.close()


def make_engine(url: str, **kwargs: Any) -> AsyncEngine:
    if not url.startswith(SQLITE_SCHEME):
        return create_async_engine(url, **kwargs)
    engine = create_async_engine(url)
    event.listen(engine.sync_engine, "connect", _on_connect)
    return engine


def schema_version() -> int:
    """Newest Alembic revision (`0006` -> 6): the local schema is create_all of the same models."""
    config = Config()
    config.set_main_option("script_location", "vtc_api.db:migrations")
    return int(ScriptDirectory.from_config(config).get_current_head() or 0)


KEEP_BACKUPS = 3
# Also the text of Postgres migration 0013.
LEGACY_TARGET_NOTE = (
    " [Paused: it targeted free-text groups or types, which no longer exist. It now targets All"
    " assets. Pick a Fleet, Vessel type or Specific vessels and re-enable it.]"
)


def _db_path(engine: AsyncEngine) -> Path:
    return Path(str(engine.url.database))


def _backups(path: Path) -> list[Path]:
    return sorted(path.parent.glob(f"{path.name}.bak-v*"), key=lambda p: p.stat().st_mtime)


def _copy_rows(old: Path, new: Path, version: int) -> None:
    """Copy every table of `old` into the freshly created schema of `new` (common columns only:
    columns added since are NULL / their default, so any model change is covered, ALTER-free)."""
    conn = sqlite3.connect(new)
    try:
        for name, args, fn in SQL_FUNCTIONS:
            conn.create_function(name, args, fn, deterministic=True)
        conn.execute("PRAGMA foreign_keys = OFF")
        conn.execute("ATTACH DATABASE ? AS old", (str(old),))
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        )]  # fmt: skip
        for table in tables:
            have = {r[1] for r in conn.execute(f'PRAGMA old.table_info("{table}")')}
            cols = [
                r[1] for r in conn.execute(f'PRAGMA main.table_info("{table}")') if r[1] in have
            ]
            if cols:
                names = ", ".join(f'"{c}"' for c in cols)
                conn.execute(
                    f'INSERT INTO main."{table}" ({names}) SELECT {names} FROM old."{table}"'
                )
        if not conn.execute("SELECT 1 FROM main.vessel_type_rules").fetchone():  # old file
            conn.executemany(
                "INSERT INTO main.vessel_type_rules (id, name, ranges, colour, symbol, position)"
                " VALUES (:id, :name, :ranges, :colour, :symbol, :position)",
                [
                    {**r, "id": r["id"].hex, "ranges": json.dumps(r["ranges"])}  # type: ignore[attr-defined]
                    for r in default_rows()
                ],
            )
        if version < 13:  # DL-14: target values are fleet / vessel type ids and MMSIs now
            for gid, mode, raw in conn.execute(
                "SELECT id, target_mode, target_values FROM main.geofences"
                " WHERE target_mode != 'all'"
            ).fetchall():
                values = json.loads(raw or "[]")
                if mode != "by_asset_list" or not all(re.fullmatch(r"\d{9}", v) for v in values):
                    conn.execute(
                        "UPDATE main.geofences SET target_mode = 'all', target_values = '[]',"
                        " enabled = 0, description = description || ? WHERE id = ?",
                        (LEGACY_TARGET_NOTE, gid),
                    )
        conn.execute(
            "INSERT OR IGNORE INTO main.roles (key) VALUES " + ", ".join(f"('{k}')" for k in ROLES)
        )
        conn.commit()
        if conn.execute("PRAGMA main.foreign_key_check").fetchone():
            raise sqlite3.IntegrityError("foreign key check failed after the copy")
    finally:
        conn.close()


async def _upgrade(engine: AsyncEngine, have: int, want: int) -> None:
    """Rebuild the file at the current schema (create_all, as for a new file), copy the data over,
    swap. The old file is backed up first and stays untouched until the swap; any failure leaves
    it (or its backup) in place."""
    path = _db_path(engine)
    async with engine.connect() as conn:
        await conn.exec_driver_sql("PRAGMA wal_checkpoint(TRUNCATE)")
    await engine.dispose()
    backup = path.with_name(f"{path.name}.bak-v{have}")
    shutil.copy2(path, backup)
    for stale in _backups(path)[:-KEEP_BACKUPS]:
        stale.unlink()
    fresh = path.with_name(f"{path.name}.upgrade")
    fresh.unlink(missing_ok=True)
    tmp = make_engine(f"{SQLITE_SCHEME}/{fresh.as_posix()}")
    try:
        async with tmp.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
            await conn.exec_driver_sql(f"PRAGMA user_version = {want}")
        await tmp.dispose()
        _copy_rows(path, fresh, have)
        for suffix in ("-wal", "-shm"):
            Path(f"{fresh}{suffix}").unlink(missing_ok=True)
            Path(f"{path}{suffix}").unlink(missing_ok=True)
        fresh.replace(path)
    except Exception as exc:
        await tmp.dispose()
        fresh.unlink(missing_ok=True)
        if not path.exists() or path.stat().st_size != backup.stat().st_size:
            shutil.copy2(backup, path)  # restore
        raise SchemaMismatch(
            f"Upgrading the database file from schema version {have} to {want} failed "
            f"({type(exc).__name__}). The file is unchanged; a copy is at {backup}."
        ) from exc


async def init_schema(engine: AsyncEngine) -> bool:
    """Create the schema and roles in an empty SQLite file, or upgrade an older file to the
    current schema (data kept, backup `<file>.bak-v<old>`). A newer file is refused.
    Returns True when the file was new (the caller seeds it)."""
    want = schema_version()
    async with engine.begin() as conn:
        have = (await conn.exec_driver_sql("PRAGMA user_version")).scalar_one()
        tables = await conn.run_sync(lambda c: inspect(c).get_table_names())
        if have == 0 and not tables:
            await conn.run_sync(Base.metadata.create_all)
            await conn.execute(insert(Role), [{"key": k} for k in ROLES])
            await conn.exec_driver_sql(f"PRAGMA user_version = {want}")
            return True
    if have > want:
        raise SchemaMismatch(
            f"The database file has schema version {have}, newer than this app ({want}). "
            "Start the newer version of the app, or move the file aside "
            "(see docs/windows-local.md)."
        )
    if have != want:
        if have == 0:
            raise SchemaMismatch(
                "The file is not a vessel tracking database (see docs/windows-local.md)."
            )
        await _upgrade(engine, have, want)
    return False
