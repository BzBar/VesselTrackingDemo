"""Server-side geofence evaluation (SPEC §6.4, FR-4, FR-5, G9; T-208).

Rules are vtc_domain.geofence (the TS engine port): this module only decides which (rule, track)
pairs reach `evaluate_geofences`, keeps presence state, and writes alerts.

- Input: fused tracks, fed after each fusion tick (Worker.fusion -> feed()); the latest position
  per track is kept until FUSION_EXPIRE_AFTER_S. Every tick evaluates all kept tracks at wall
  clock time (loiter dwell grows without new reports), off the event loop (to_thread).
- Prefilter: an STRtree of each rule's bounding box. A pair is evaluated by the engine if the
  track is inside the box or was inside the zone; any other matching pair is "outside", which is
  what the engine would record (first sighting) or leave unchanged. Same alerts as the engine.
- Presence (SPEC §5.4) in Redis: hash `geofence:presence:{track id}`, field = rule id, value
  "inside(0/1),enteredAtMs,lastAlertAtMs". One hash per track so one TTL (track lifetime + 60 s,
  refreshed while the track reports) covers all its rules. Loaded when a track first shows up,
  so a restart continues the same state machine (no repeat alerts, same cooldowns).
- Rules, fleets (MMSI -> fleet ids, by_group), vessel type rules (AIS code -> rule id, by_type) and
  the asset attributes shown in alerts reload on every worker reconcile (start, `config.changed`,
  periodic).
- Alerts: inserted as `vtc_app` BEFORE the presence write, so a crash or a PostgreSQL outage
  never leaves Redis claiming an alert that has no row: after a restart the engine fires again.
  Dedupe (migration 0005, see dedupe_key()): entry / exit and exclusion use rule:track:in|out,
  unique among OPEN alerts, so that repeat adds no row and a breach after an ack opens a new
  alert. Loiter / speed use rule:track:stay:{enteredAtMs}, unique whatever the status: one
  alert per stay (the engine's 18 s repeats, an ack or a resolve never re-alert in that stay).
  While PostgreSQL is down the queue is retried each tick (bounded by MAX_UNSENT); a row
  PostgreSQL rejects (data/constraint error) is retried MAX_TRIES times in its own savepoint,
  then dropped and logged.
  Each new row is published on `alerts.new` as vtc_api.alerts.AlertOut.
"""

import asyncio
import math
import time
import uuid
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import shapely
import structlog
from redis.asyncio import Redis
from sqlalchemy import or_, select, text
from sqlalchemy.exc import DataError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from vtc_api.alerts import CHANNEL, AlertOut
from vtc_api.db.models import Asset, Fleet, Geofence, VesselTypeRule
from vtc_api.geofences import out, with_geojson
from vtc_domain.geofence import ZonePresenceState, asset_matches_rule, evaluate_geofences
from vtc_domain.models import (
    CircleGeometry,
    GeofenceGeometry,
    GeofenceZone,
    NormalizedTrack,
    SpatialAlertEvent,
    TrackAsset,
)
from vtc_domain.spatial import EARTH_RADIUS_KM, KM_PER_NAUTICAL_MILE

from vtc_worker import metrics

log = structlog.get_logger("vtc_worker.geofencing")
PRESENCE = "geofence:presence:"
EVAL_INTERVAL_S = 1.0  # also runs after every fusion tick
MAX_UNSENT = 10_000  # alerts kept for retry while PostgreSQL is down
MAX_TRIES = 5  # inserts of one alert that PostgreSQL rejects before it is dropped
OUTSIDE = ZonePresenceState(inside=False, entered_at_ms=0, last_alert_at_ms=0)

STAY = ":stay:"  # loiter / speed dedupe keys: rule:track:stay:{enteredAtMs}
STAY_RULES = ("loiter_limit", "speed_limit")
INSERT_ALERT = """
INSERT INTO alerts (geofence_id, asset_id, track_id, rule_type, severity, reason, geom,
                    opened_at, dedupe_key)
SELECT g.id, (SELECT id FROM assets WHERE domain = :domain AND identifier = :identifier),
       :track_id, :rule_type, :severity, :reason,
       ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)::geography, :opened_at, :dedupe_key
FROM geofences g WHERE g.id = CAST(:geofence_id AS uuid)
ON CONFLICT (dedupe_key) WHERE {arbiter} DO NOTHING
RETURNING id, asset_id
"""  # a rule deleted meanwhile: no row (the FK would refuse it)
# The arbiter must repeat the partial unique index's predicate (migration 0005).
INSERT_OPEN = text(INSERT_ALERT.format(arbiter="status = 'open'"))
INSERT_STAY = text(INSERT_ALERT.format(arbiter=f"dedupe_key LIKE '%{STAY}%'"))
# SQLite (profile local): no uuid default, ::geography or CAST AS uuid; UUIDs are 32-hex text.
INSERT_ALERT_SQLITE = """
INSERT INTO alerts (id, geofence_id, asset_id, track_id, rule_type, severity, reason, geom,
                    opened_at, dedupe_key)
SELECT :id, g.id, (SELECT id FROM assets WHERE domain = :domain AND identifier = :identifier),
       :track_id, :rule_type, :severity, :reason, 'POINT(' || :lon || ' ' || :lat || ')',
       :opened_at, :dedupe_key
FROM geofences g WHERE g.id = :geofence_id
ON CONFLICT (dedupe_key) WHERE {arbiter} DO NOTHING
RETURNING id, asset_id
"""
INSERT_OPEN_SQLITE = text(INSERT_ALERT_SQLITE.format(arbiter="status = 'open'"))
INSERT_STAY_SQLITE = text(INSERT_ALERT_SQLITE.format(arbiter=f"dedupe_key LIKE '%{STAY}%'"))


def envelope(g: GeofenceGeometry) -> shapely.Polygon:
    """[lon, lat] box holding every point the engine counts as inside (1% margin on circles)."""
    if isinstance(g, CircleGeometry):
        lat, lon = g.center
        d = g.radius_nm * KM_PER_NAUTICAL_MILE / EARTH_RADIUS_KM  # radians
        s = math.sin(min(d, math.pi / 2)) / max(math.cos(math.radians(lat)), 1e-12)
        dlat = math.degrees(d) * 1.01 + 1e-9
        if s >= 1 or abs(lat) + dlat >= 90:  # cap holds a pole: every longitude
            return shapely.box(-180, max(-90, lat - dlat), 180, min(90, lat + dlat))
        dlon = math.degrees(math.asin(s)) * 1.01 + 1e-9
        west, east = lon - dlon, lon + dlon
        if west < -180 or east > 180:  # crosses the antimeridian
            west, east = -180, 180
        return shapely.box(west, lat - dlat, east, lat + dlat)
    lats = [p[0] for p in g.rings[0]]
    lons = [p[1] for p in g.rings[0]]
    return shapely.box(min(lons), min(lats), max(lons), max(lats))


class Rules:
    """Enabled rules in engine order plus an STRtree of their bounding boxes."""

    def __init__(self, zones: list[GeofenceZone]) -> None:
        self.zones = zones
        self.tree = shapely.STRtree([envelope(z.geometry) for z in zones])


def evaluate(
    rules: Rules,
    assets: list[TrackAsset],
    presence: dict[str, ZonePresenceState],
    now_ms: int,
) -> tuple[list[SpatialAlertEvent], set[str]]:
    """vtc_domain.geofence.evaluate_geofences for every rule x asset, prefiltered. Mutates
    `presence` like the engine; returns the alerts and the ids of assets whose state changed."""
    alerts: list[SpatialAlertEvent] = []
    changed: set[str] = set()
    if not rules.zones or not assets:
        return alerts, changed
    points = shapely.points([a.lon for a in assets], [a.lat for a in assets])
    hit_asset, hit_rule = rules.tree.query(points)
    near: list[set[int]] = [set() for _ in rules.zones]
    for a, r in zip(hit_asset.tolist(), hit_rule.tolist(), strict=True):
        near[r].add(a)
    for r, rule in enumerate(rules.zones):
        if not rule.enabled:
            continue
        selected: list[int] = []
        for i, asset in enumerate(assets):
            key = f"{rule.id}::{asset.id}"
            prev = presence.get(key)
            if i in near[r] or (prev is not None and prev.inside):
                selected.append(i)
            elif prev is None and asset_matches_rule(asset, rule):
                presence[key] = OUTSIDE  # the engine's first sighting outside, without the test
                changed.add(asset.id)
        if selected:
            keys = [f"{rule.id}::{assets[i].id}" for i in selected]
            before = [presence.get(k) for k in keys]
            alerts += evaluate_geofences([assets[i] for i in selected], [rule], presence, now_ms)
            changed.update(
                assets[i].id
                for i, k, b in zip(selected, keys, before, strict=True)
                if presence.get(k) != b
            )
    return alerts, changed


def encode(s: ZonePresenceState) -> str:
    return f"{int(s.inside)},{s.entered_at_ms},{s.last_alert_at_ms}"


def decode(value: str) -> ZonePresenceState | None:
    try:
        inside, entered, last = value.split(",")
        return ZonePresenceState(
            inside=inside == "1", entered_at_ms=int(entered), last_alert_at_ms=int(last)
        )
    except ValueError:
        return None


def type_rule_id(code: int | None, type_rules: list[tuple[str, list[list[int]]]]) -> str | None:
    for rule_id, ranges in type_rules:
        if code is not None and any(lo <= code <= hi for lo, hi in ranges):
            return rule_id
    return None


def as_asset(
    key: str,
    t: NormalizedTrack,
    attrs: tuple[str, str],
    fleet_ids: list[str] = [],  # noqa: B006 - never mutated
    type_rule: str | None = None,
) -> TrackAsset:
    return TrackAsset.model_construct(  # fields the fused track lacks are empty, as in the TS demo
        id=key, domain=t.domain, identifier=t.identifier, callsign=t.callsign or "",
        name=t.name or "", asset_type=attrs[0], fleet_group=attrs[1], fleet_ids=fleet_ids,
        vessel_type_rule_id=type_rule, lat=t.lat, lon=t.lon,
        speed_kts=t.speed_kts or 0.0, heading_deg=t.heading_deg or 0.0,
        altitude_ft=t.altitude_ft or 0.0, nav_status=t.nav_status or "",
        destination=t.destination or "", eta_label="", operator="", source_adapter=t.source_id,
        trail=[], waypoints=[], waypoint_index=0, base_speed_kts=0.0,
    )  # fmt: skip


@dataclass(slots=True)
class Pending:
    alert: SpatialAlertEvent
    dedupe_key: str
    tries: int = 0  # rejected by PostgreSQL (not outages)


class GeofenceEvaluator:
    def __init__(
        self, redis: Redis, db: async_sessionmaker[AsyncSession], expire_after_s: float
    ) -> None:
        self.redis, self.db = redis, db
        self.expire_after_s = expire_after_s
        self.ttl = int(expire_after_s) + 60
        self.rules = Rules([])
        self.pruned_for: Rules | None = None
        self.attrs: dict[str, tuple[str, str]] = {}  # track id -> (asset_type, fleet_group)
        self.fleets: dict[str, list[str]] = {}  # MMSI -> ids of the fleets holding it
        self.type_rules: list[tuple[str, list[list[int]]]] = []  # (vessel type rule id, ranges)
        self.tracks: dict[str, tuple[float, NormalizedTrack]] = {}  # id -> (heard, track)
        self.presence: dict[str, ZonePresenceState] = {}  # engine keys "{rule}::{track}"
        self.loaded: set[str] = set()  # tracks whose Redis presence is in self.presence
        self.dirty: set[str] = set()  # tracks whose presence hash must be (re)written
        self.refreshed: dict[str, float] = {}
        self.unsent: list[Pending] = []
        self.wake = asyncio.Event()
        self.durations: list[float] = []  # seconds per evaluation, since the last log

    async def load(self) -> None:
        """Enabled rules and asset attributes from PostgreSQL (each reconcile)."""
        async with self.db() as session:
            rows = (await session.execute(with_geojson().where(Geofence.enabled))).all()
            attrs = await session.execute(
                select(Asset.domain, Asset.identifier, Asset.asset_type, Asset.fleet_group).where(
                    or_(Asset.asset_type.is_not(None), Asset.fleet_group.is_not(None))
                )
            )
            fleets = (await session.execute(select(Fleet.id, Fleet.mmsis))).all()
            type_rules = (
                await session.execute(select(VesselTypeRule.id, VesselTypeRule.ranges))
            ).all()
        zones = []
        for row, geojson in rows:
            try:
                zones.append(out(row, geojson))
            except Exception:
                log.warning("geofence_skipped", id=str(row.id), exc_info=True)
        self.attrs = {f"{d}:{i}": (t or "", g or "") for d, i, t, g in attrs.all()}
        self.fleets = {}
        for fleet_id, mmsis in fleets:
            for mmsi in mmsis:
                self.fleets.setdefault(mmsi, []).append(str(fleet_id))
        self.type_rules = [(str(i), r) for i, r in type_rules]
        self.rules = Rules(sorted(zones, key=lambda z: z.id))

    def feed(self, accepted: dict[str, NormalizedTrack]) -> None:
        """Fusion hook (no I/O): this tick's accepted tracks."""
        now = time.time()
        for key, t in accepted.items():
            self.tracks[key] = (now, t)
            if now - self.refreshed.get(key, 0.0) > self.ttl / 2:
                self.dirty.add(key)  # keeps the presence TTL ahead of the track's
        self.wake.set()

    async def run(self) -> None:
        while True:
            with suppress(TimeoutError):
                await asyncio.wait_for(self.wake.wait(), EVAL_INTERVAL_S)
            self.wake.clear()
            try:
                await self.step(time.time())
            except Exception:
                log.exception("geofence_tick_failed")

    async def step(self, now: float) -> int:
        """Evaluate, insert alerts, then save presence (skipped if the insert failed)."""
        started = time.monotonic()
        await self.tick(now)
        elapsed = time.monotonic() - started
        self.durations.append(elapsed)
        metrics.GEOFENCE_EVAL.observe(elapsed)
        rows = await self.persist()  # raises while PostgreSQL is down: presence stays unsaved
        await self.save_presence(now)
        return rows

    async def tick(self, now: float) -> list[SpatialAlertEvent]:
        """Evaluate every live track; queue new alerts for persist(). No presence write."""
        rules = self.rules
        for key in [
            k for k, (heard, _) in self.tracks.items() if now - heard >= self.expire_after_s
        ]:
            del self.tracks[key]
            self.loaded.discard(key)
            self.refreshed.pop(key, None)
            self.dirty.discard(key)
            for z in rules.zones:
                self.presence.pop(f"{z.id}::{key}", None)
        if self.pruned_for is not rules:  # rules changed: forget state of deleted ones
            ids = {z.id for z in rules.zones}
            self.presence = {k: s for k, s in self.presence.items() if k.split("::")[0] in ids}
            self.pruned_for = rules
        # Snapshot first: feed() may add tracks during the await; they wait for the next tick
        # (evaluating them without their presence would look like a first sighting).
        live = list(self.tracks.items())
        await self.load_presence([k for k, _ in live if k not in self.loaded])
        assets = [
            as_asset(
                k, t, self.attrs.get(k, ("", "")),
                self.fleets.get(t.identifier, []) if t.domain == "vessel" else [],
                type_rule_id(t.vessel_type, self.type_rules) if t.domain == "vessel" else None,
            )
            for k, (_, t) in live
        ]  # fmt: skip
        alerts, changed = await asyncio.to_thread(
            evaluate, rules, assets, self.presence, round(now * 1000)
        )
        self.dirty |= changed
        for a in alerts:
            self.unsent.append(Pending(a, self.dedupe_key(a)))
        if len(self.unsent) > MAX_UNSENT:
            log.error("alerts_dropped", count=len(self.unsent) - MAX_UNSENT)
            del self.unsent[:-MAX_UNSENT]
        return alerts

    def dedupe_key(self, a: SpatialAlertEvent) -> str:
        """Loiter / speed: one alert per stay in the zone, whatever its status (an ack or a
        resolve silences the rest of that stay; leaving and re-entering starts a new one).
        Entry / exit and exclusion: one OPEN alert per direction (a breach after an ack alerts)."""
        s = self.presence[f"{a.rule_id}::{a.asset_id}"]
        if a.rule_type in STAY_RULES:
            return f"{a.rule_id}:{a.asset_id}{STAY}{s.entered_at_ms}"
        return f"{a.rule_id}:{a.asset_id}:{'in' if s.inside else 'out'}"

    async def load_presence(self, keys: list[str]) -> None:
        if not keys:
            return
        async with self.redis.pipeline(transaction=False) as pipe:
            for key in keys:
                pipe.hgetall(PRESENCE + key)
            hashes: list[dict[str, str]] = await pipe.execute()
        for key, fields in zip(keys, hashes, strict=True):
            for rule_id, value in fields.items():
                if (s := decode(value)) is not None:
                    self.presence.setdefault(f"{rule_id}::{key}", s)
            self.loaded.add(key)

    async def save_presence(self, now: float) -> None:
        rules = self.rules
        dirty = [k for k in self.dirty if k in self.tracks]
        if not dirty:
            return
        written: list[str] = []
        async with self.redis.pipeline(transaction=False) as pipe:
            for key in dirty:
                fields = {
                    z.id: encode(s)
                    for z in rules.zones
                    if (s := self.presence.get(f"{z.id}::{key}")) is not None
                }
                if fields:
                    pipe.hset(PRESENCE + key, mapping=fields)  # type: ignore[arg-type]
                    pipe.expire(PRESENCE + key, self.ttl)
                    written.append(key)
            await pipe.execute()
        self.dirty.clear()
        self.refreshed.update(dict.fromkeys(written, now))  # no hash yet: refresh on next feed

    async def persist(self) -> int:
        """Insert queued alerts (dedupe in the DB), then publish the new ones. Returns rows."""
        if not self.unsent:
            return 0
        names = {z.id: z.name for z in self.rules.zones}
        new: list[AlertOut] = []
        kept: list[Pending] = []
        async with self.db() as session:
            for p in self.unsent:
                a, dedupe_key = p.alert, p.dedupe_key
                domain, identifier = a.asset_id.split(":", 1)
                opened = datetime.fromisoformat(a.timestamp)
                params = {
                    "geofence_id": a.rule_id, "domain": domain, "identifier": identifier,
                    "track_id": a.asset_id, "rule_type": a.rule_type, "severity": a.severity,
                    "reason": a.reason, "lat": a.lat, "lon": a.lon, "opened_at": opened,
                    "dedupe_key": dedupe_key,
                }  # fmt: skip
                stay = STAY in dedupe_key
                stmt = INSERT_STAY if stay else INSERT_OPEN
                if session.get_bind().dialect.name == "sqlite":
                    stmt = INSERT_STAY_SQLITE if stay else INSERT_OPEN_SQLITE
                    params |= {
                        "id": uuid.uuid4().hex, "geofence_id": uuid.UUID(a.rule_id).hex,
                        "opened_at": opened.astimezone(UTC).replace(tzinfo=None).isoformat(" "),
                    }  # fmt: skip
                try:
                    async with session.begin_nested():  # one rejected row spares the others
                        row = (await session.execute(stmt, params)).one_or_none()
                except (DataError, IntegrityError):  # outages raise other errors: all kept
                    p.tries += 1
                    if p.tries < MAX_TRIES:
                        kept.append(p)
                    else:
                        log.error("alert_dropped", rule=a.rule_id, track=a.asset_id, exc_info=True)
                    continue
                if row is not None:
                    new.append(alert_out(a, row, names.get(a.rule_id), opened))
            await session.commit()
        self.unsent = kept
        for alert in new:
            try:
                await self.redis.publish(CHANNEL, alert.model_dump_json())
            except Exception:  # the row is stored; clients still get it from GET /alerts
                log.warning("alert_publish_failed", id=str(alert.id), exc_info=True)
        if new:
            log.info("alerts_opened", count=len(new))
        return len(new)


def alert_out(a: SpatialAlertEvent, row: Any, name: str | None, opened: datetime) -> AlertOut:
    return AlertOut(
        id=row[0], geofence_id=a.rule_id, geofence_name=name, asset_id=row[1],  # type: ignore[arg-type]
        track_id=a.asset_id, rule_type=a.rule_type, severity=a.severity, reason=a.reason,
        lat=a.lat, lon=a.lon, opened_at=opened.astimezone(UTC), status="open",
    )  # fmt: skip
