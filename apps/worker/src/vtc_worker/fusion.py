"""Track fusion (SPEC §5.1, §6.3): one live track per `domain:identifier`, latest state + short
trail in Redis (SPEC §5.4), `assets.last_*` snapshot in PostgreSQL for warm start.
No history (NFR-6).

Merge rules (TrackMerger.merge), in order:
1. key = `domain:identifier`, identifier stripped and lower-cased; anything outside
   [0-9a-z~._-]{1,64} is dropped (`dropped_invalid`): it becomes a Redis key name.
   So is |lat| > GEO_MAX_LAT or a non-finite lon (Redis GEOADD refuses them). Text fields
   lose control characters and lone surrogates (PostgreSQL/cjson refuse them).
2. Report time more than MAX_SKEW_S in the future: dropped (`dropped_future`).
3. Rank = (adapters.FUSION_TIER[kind], data_sources.priority), compared as a tuple. A lower rank
   than the track's last accepted source is dropped (`dropped_priority`) until that source has
   been silent (receive time) for FUSION_HOLD_DOWN_S.
4. Report time <= the last accepted one, from any source: dropped (`dropped_out_of_order`). A
   higher rank may reclaim with up to REORDER_TOLERANCE_S older time (clock skew between feeds).

Redis (all values strings; "" = unknown):
- `track:{id}` hash: id, domain, identifier, source_id, ts (epoch ms), lat, lon, speed_kts,
  heading_deg, altitude_ft, callsign, name, nav_status, destination, vessel_type (AIS ship
  type code), stale ("0"/"1"), old_data ("true"/"false": the source flags the report as old).
- `tracks:geo` GEO set, member = id. `trail:{id}` list, newest first, entries "ts,lat,lon"
  (epoch ms), one per TRAIL_STEP_S, trimmed to TRAIL_MINUTES and TRAIL_MINUTES*60/TRAIL_STEP_S.
- Stale (no report for FUSION_STALE_AFTER_S, by report time): `stale` = "1". Expired
  (FUSION_EXPIRE_AFTER_S): removed from the hash, trail and geo set. Key TTLs back this up.

`tracks.delta` pub/sub (for T-207), compact JSON, one message per tick, split so no message holds
more than DELTA_MAX_ITEMS entries in any list:
  {"ts": <epoch ms>, "upserts": [<track hash fields, stale omitted, null for unknown>],
   "stale": [<id>], "removed": [<id>]}
"""

import json
import math
import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import structlog
from redis.asyncio import Redis
from sqlalchemy import func, or_, select, text
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from vtc_api.db.models import Asset, DataSource
from vtc_domain.models import NormalizedTrack

log = structlog.get_logger("vtc_worker.fusion")
GEO = "tracks:geo"
DELTA_CHANNEL = "tracks.delta"
MAX_SKEW_S = 30.0
REORDER_TOLERANCE_S = 2.0
TRAIL_STEP_S = 10.0  # 2k tracks x 180 points stays in the tens of MB
DELTA_MAX_ITEMS = 500  # ~75 KB per message
LOWEST: tuple[int, int] = (-1, 0)  # unknown/removed source, warm-started state
Rank = tuple[int, int]
_IDENT = re.compile(r"[0-9a-z~._-]{1,64}")
# PostgreSQL text refuses NUL; lone surrogates (JSON "\ud800") break cjson and UTF-8 encoding.
_CONTROL = re.compile(r"[\x00-\x1f\x7f\ud800-\udfff]")
GEO_MAX_LAT = 85.05112878  # Redis GEOADD refuses beyond (Web Mercator)
SNAPSHOT_MAX_RETRIES = 3  # then the rows are dropped: a poisoned row cannot block every snapshot

# One call per tick: redis-py spends ~30 us packing/parsing each command, 2k tracks ~ 60+ ms.
# Keys are built in the script: fine for single-node Redis (SPEC §5.4), not for Redis Cluster.
# ARGV: docs JSON, trail flags JSON (per doc), trail cutoff (epoch ms), trail max length, TTL s.
# A trail push also trims by length and by age (entries start with their epoch ms) and refreshes
# both TTLs (TTL >> TRAIL_STEP_S).
TRACKS_UPSERT = """
local trail = cjson.decode(ARGV[2])
local cutoff, len, ttl = tonumber(ARGV[3]), tonumber(ARGV[4]), ARGV[5]
for i, d in ipairs(cjson.decode(ARGV[1])) do
  -- merge() already drops these; checked here before any write so one entry can't abort the tick
  if math.abs(d.lat) <= 85.05112878 and math.abs(d.lon) <= 180 then
  local key = 'track:' .. d.id
  local f = {'stale', '0'}
  for name, v in pairs(d) do
    f[#f + 1] = name
    f[#f + 1] = v == cjson.null and '' or tostring(v)
  end
  redis.call('HSET', key, unpack(f))
  redis.call('GEOADD', KEYS[1], d.lon, d.lat, d.id)
  if trail[i] then
    local t = 'trail:' .. d.id
    redis.call('LPUSH', t, string.format('%.0f,%.5f,%.5f', d.ts, d.lat, d.lon))
    redis.call('LTRIM', t, 0, len - 1)
    while true do
      local tail = redis.call('LINDEX', t, -1)
      if not tail or tonumber(string.match(tail, '^[^,]+')) >= cutoff then break end
      redis.call('RPOP', t)
    end
    redis.call('EXPIRE', t, ttl)
    redis.call('EXPIRE', key, ttl)
  end
  end
end
"""

SNAPSHOT_SQL = text("""
INSERT INTO assets (domain, identifier, callsign, name, last_geom, last_ts, last_speed_kts,
                    last_heading_deg, last_altitude_ft, last_source_id)
SELECT u.domain, u.identifier, u.callsign, u.name,
       ST_SetSRID(ST_MakePoint(u.lon, u.lat), 4326)::geography, u.ts, u.speed, u.heading,
       u.altitude, (SELECT id FROM data_sources WHERE id = u.source_id)
FROM unnest(CAST(:domain AS text[]), CAST(:identifier AS text[]), CAST(:callsign AS text[]),
            CAST(:name AS text[]), CAST(:lat AS float8[]), CAST(:lon AS float8[]),
            CAST(:ts AS timestamptz[]), CAST(:speed AS float8[]), CAST(:heading AS float8[]),
            CAST(:altitude AS float8[]), CAST(:source_id AS uuid[]))
     AS u(domain, identifier, callsign, name, lat, lon, ts, speed, heading, altitude, source_id)
ON CONFLICT (domain, identifier) DO UPDATE SET
  callsign = COALESCE(EXCLUDED.callsign, assets.callsign),
  name = COALESCE(EXCLUDED.name, assets.name),
  last_geom = EXCLUDED.last_geom, last_ts = EXCLUDED.last_ts,
  last_speed_kts = EXCLUDED.last_speed_kts, last_heading_deg = EXCLUDED.last_heading_deg,
  last_altitude_ft = EXCLUDED.last_altitude_ft, last_source_id = EXCLUDED.last_source_id
WHERE assets.last_ts IS NULL OR EXCLUDED.last_ts > assets.last_ts
""")

WARM_SQL = text("""
SELECT domain, identifier, ST_Y(last_geom::geometry), ST_X(last_geom::geometry), last_ts,
       last_speed_kts, last_heading_deg, last_altitude_ft, callsign, name, last_source_id
FROM assets WHERE last_ts > :since AND last_geom IS NOT NULL
""")


async def snapshot_sqlite(session: AsyncSession, tracks: list[NormalizedTrack]) -> None:
    """SNAPSHOT_SQL for SQLite (profile local): same upsert, one row at a time."""
    ids = {u for t in tracks if (u := _uuid(t.source_id))}
    known = set(await session.scalars(select(DataSource.id).where(DataSource.id.in_(ids))))
    for t in tracks:
        sid = _uuid(t.source_id)
        row = {
            "domain": t.domain, "identifier": t.identifier, "callsign": t.callsign,
            "name": t.name, "last_geom": f"POINT({t.lon} {t.lat})", "last_ts": t.ts,
            "last_speed_kts": t.speed_kts, "last_heading_deg": t.heading_deg,
            "last_altitude_ft": t.altitude_ft, "last_source_id": sid if sid in known else None,
        }  # fmt: skip
        stmt = sqlite_insert(Asset).values(row)
        new = stmt.excluded
        update: dict[str, Any] = {k: new[k] for k in row if k not in ("domain", "identifier")}
        update["callsign"] = func.coalesce(new.callsign, Asset.callsign)
        update["name"] = func.coalesce(new.name, Asset.name)
        await session.execute(
            stmt.on_conflict_do_update(
                index_elements=["domain", "identifier"],
                set_=update,
                where=or_(Asset.last_ts.is_(None), new.last_ts > Asset.last_ts),
            )
        )


def track_key(domain: str, identifier: str) -> str | None:
    ident = identifier.strip().lower()
    return f"{domain}:{ident}" if _IDENT.fullmatch(ident) else None


TEXT_FIELDS = ("callsign", "name", "nav_status", "destination")


def _text(v: str | None) -> str | None:
    return _CONTROL.sub("", v) or None if v is not None else None


def _finite(v: float | None) -> float | None:
    return v if v is not None and math.isfinite(v) else None


@dataclass(slots=True)
class Latest:
    ts: float  # report time, epoch s
    rank: Rank
    heard: float  # receive time, epoch s (hold-down)
    trail_at: float = 0.0
    stale: bool = False


class TrackMerger:
    """Merge rules and per-key state (module docstring). No I/O."""

    def __init__(self, hold_down_s: float) -> None:
        self.hold_down_s = hold_down_s
        self.latest: dict[str, Latest] = {}
        self.accepted: dict[str, NormalizedTrack] = {}  # this tick's winners, see take()
        self.counts = dict.fromkeys(
            ("accepted", "dropped_out_of_order", "dropped_priority", "dropped_future",
             "dropped_invalid"), 0,
        )  # fmt: skip

    def merge(self, t: NormalizedTrack, rank: Rank, now: float) -> str | None:
        key = track_key(t.domain, t.identifier)
        ts = round(t.ts.timestamp() * 1000) / 1000  # ms, as stored in Redis (exact in Lua)
        last = self.latest.get(key) if key else None
        if key is None or not (abs(t.lat) <= GEO_MAX_LAT and math.isfinite(t.lon)):
            reason = "dropped_invalid"
        elif ts > now + MAX_SKEW_S:
            reason = "dropped_future"
        elif last and rank < last.rank and now - last.heard < self.hold_down_s:
            reason = "dropped_priority"
        elif last and ts <= last.ts - (REORDER_TOLERANCE_S if rank > last.rank else 0.0):
            reason = "dropped_out_of_order"
        else:
            self.counts["accepted"] += 1
            self.latest[key] = Latest(ts, rank, now, last.trail_at if last else 0.0)
            heading = _finite(t.heading_deg)
            speed = _finite(t.speed_kts)
            self.accepted[key] = t.model_copy(
                update={
                    "identifier": key.split(":", 1)[1],
                    "ts": datetime.fromtimestamp(ts, UTC),
                    "heading_deg": heading % 360 if heading is not None else None,
                    "speed_kts": speed if speed is not None and speed >= 0 else None,
                    "altitude_ft": _finite(t.altitude_ft),
                    **{f: _text(getattr(t, f)) for f in TEXT_FIELDS},
                }
            )
            return key
        self.counts[reason] += 1
        return None

    def take(self) -> dict[str, NormalizedTrack]:
        accepted, self.accepted = self.accepted, {}
        return accepted

    def sweep(
        self, now: float, stale_after: float, expire_after: float
    ) -> tuple[list[str], list[str]]:
        """Newly stale keys, then expired keys (forgotten here)."""
        stale: list[str] = []
        removed: list[str] = []
        for key, s in list(self.latest.items()):
            if now - s.ts >= expire_after:
                del self.latest[key]
                removed.append(key)
            elif now - s.ts >= stale_after and not s.stale:
                s.stale = True
                stale.append(key)
        return stale, removed


def _doc(key: str, t: NormalizedTrack) -> dict[str, Any]:
    return {
        "id": key, "domain": t.domain, "identifier": t.identifier, "source_id": t.source_id,
        "ts": round(t.ts.timestamp() * 1000), "lat": t.lat, "lon": t.lon, "speed_kts": t.speed_kts,
        "heading_deg": t.heading_deg, "altitude_ft": t.altitude_ft, "callsign": t.callsign,
        "name": t.name, "nav_status": t.nav_status, "destination": t.destination,
        "vessel_type": t.vessel_type, "old_data": t.old_data,
    }  # fmt: skip


def _json(value: object) -> str:
    return json.dumps(value, separators=(",", ":"))


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


class LiveStore:
    """Redis latest state, trail and delta; assets snapshot; warm start."""

    def __init__(
        self,
        redis: Redis,
        db: async_sessionmaker[AsyncSession],
        trail_minutes: int,
        stale_after_s: float,
        expire_after_s: float,
    ) -> None:
        self.redis = redis
        self.db = db
        self.trail_s = trail_minutes * 60
        self.trail_len = math.ceil(self.trail_s / TRAIL_STEP_S)
        self.stale_after_s = stale_after_s
        self.expire_after_s = expire_after_s
        self.ttl = int(expire_after_s + TRAIL_STEP_S) + 60  # backstop: sweep() removes first
        self.tracks_upsert = redis.register_script(TRACKS_UPSERT)
        self.dirty: dict[str, NormalizedTrack] = {}  # accepted since the last snapshot
        self.failures: dict[str, int] = {}  # failed snapshot attempts per dirty key

    async def write(self, merger: TrackMerger, now: float) -> int:
        """One pipeline + delta for this tick's accepted tracks and the stale sweep."""
        accepted = merger.take()
        stale, removed = merger.sweep(now, self.stale_after_s, self.expire_after_s)
        if not (accepted or stale or removed):
            return 0
        upserts = [_doc(key, t) for key, t in accepted.items()]
        trail = []
        for key in accepted:
            state = merger.latest[key]
            trail.append(now - state.trail_at >= TRAIL_STEP_S)
            if trail[-1]:
                state.trail_at = now
        async with self.redis.pipeline(transaction=False) as pipe:
            if upserts:
                cutoff_ms = round((now - self.trail_s) * 1000)
                args: list[str | int] = [
                    _json(upserts),
                    _json(trail),
                    cutoff_ms,
                    self.trail_len,
                    self.ttl,
                ]
                await self.tracks_upsert(keys=[GEO], args=args, client=pipe)
            for key in stale:
                pipe.hset(f"track:{key}", "stale", "1")
            if removed:
                pipe.zrem(GEO, *removed)
                pipe.delete(*(f"{p}:{k}" for k in removed for p in ("track", "trail")))
            for i in range(0, max(len(upserts), len(stale), len(removed)), DELTA_MAX_ITEMS):
                part = slice(i, i + DELTA_MAX_ITEMS)
                delta = {"ts": round(now * 1000), "upserts": upserts[part], "stale": stale[part],
                         "removed": removed[part]}  # fmt: skip
                pipe.publish(DELTA_CHANNEL, _json(delta))
            await pipe.execute()
        self.dirty.update(accepted)
        for key in accepted:  # a newer report gets fresh snapshot attempts
            self.failures.pop(key, None)
        for key in removed:
            self.dirty.pop(key, None)
            self.failures.pop(key, None)
        return len(accepted)

    async def snapshot(self) -> int:
        """assets upsert by (domain, identifier) + last_* in one statement; newer ts wins."""
        rows, self.dirty = self.dirty, {}
        if not rows:
            return 0
        tracks = list(rows.values())
        params = {
            "domain": [t.domain for t in tracks],
            "identifier": [t.identifier for t in tracks],
            "callsign": [t.callsign for t in tracks],
            "name": [t.name for t in tracks],
            "lat": [t.lat for t in tracks],
            "lon": [t.lon for t in tracks],
            "ts": [t.ts for t in tracks],
            "speed": [t.speed_kts for t in tracks],
            "heading": [t.heading_deg for t in tracks],
            "altitude": [t.altitude_ft for t in tracks],
            "source_id": [_uuid(t.source_id) for t in tracks],
        }
        try:
            async with self.db() as session:
                if session.get_bind().dialect.name == "sqlite":
                    await snapshot_sqlite(session, tracks)
                else:
                    await session.execute(SNAPSHOT_SQL, params)
                await session.commit()
        except BaseException:
            for key in rows:
                self.failures[key] = self.failures.get(key, 0) + 1
            retry = {k: t for k, t in rows.items() if self.failures[k] < SNAPSHOT_MAX_RETRIES}
            if len(retry) < len(rows):
                log.warning("snapshot_rows_dropped", rows=len(rows) - len(retry))
            for key in rows.keys() - retry.keys():
                del self.failures[key]
            self.dirty = retry | self.dirty  # newer reports win
            raise
        for key in rows:
            self.failures.pop(key, None)
        return len(rows)

    async def warm_start(self, merger: TrackMerger, now: float) -> int:
        """Seed fusion state from Redis (it survives worker restarts), then add newer positions
        from the assets snapshot (Redis lost). Tracks older than the expiry stay out."""
        members = [str(m) for m in await self.redis.zrange(GEO, 0, -1)]
        async with self.redis.pipeline(transaction=False) as pipe:
            for m in members:
                pipe.hget(f"track:{m}", "ts")
            stamps: list[str | None] = await pipe.execute()
        orphans = [m for m, ts in zip(members, stamps, strict=True) if not ts]
        if orphans:  # hash expired while no worker ran
            await self.redis.zrem(GEO, *orphans)
        for m, ts in zip(members, stamps, strict=True):
            if ts:
                merger.latest[m] = Latest(int(ts) / 1000, LOWEST, 0.0)
        async with self.db() as session:
            since = datetime.fromtimestamp(now - self.expire_after_s, UTC)
            if session.get_bind().dialect.name == "sqlite":
                result = await session.execute(
                    select(
                        Asset.domain, Asset.identifier, func.ST_Y(Asset.last_geom),
                        func.ST_X(Asset.last_geom), Asset.last_ts, Asset.last_speed_kts,
                        Asset.last_heading_deg, Asset.last_altitude_ft, Asset.callsign,
                        Asset.name, Asset.last_source_id,
                    ).where(Asset.last_ts > since, Asset.last_geom.is_not(None))
                )  # fmt: skip
            else:
                result = await session.execute(WARM_SQL, {"since": since})
        for row in result.all():
            src = str(row[10]) if row[10] else ""
            t = NormalizedTrack(
                source_id=src, domain=row[0], identifier=row[1], lat=row[2], lon=row[3],
                ts=row[4], speed_kts=row[5], heading_deg=row[6], altitude_ft=row[7],
                callsign=row[8], name=row[9],
            )  # fmt: skip
            merger.merge(t, LOWEST, now)
        restored = len(merger.accepted)
        await self.write(merger, now)
        self.dirty.clear()  # these came from the snapshot
        merger.counts = dict.fromkeys(merger.counts, 0)  # count live reports only
        return restored
