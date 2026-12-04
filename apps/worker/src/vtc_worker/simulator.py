"""`simulator` adapter (FR-10, dev/test only): the web seed-fleet simulation, or N synthetic tracks.

Registered only when FEATURE_SIMULATOR is on (vtc_worker.app). Movement is the web tick
(apps/web/src/stores/tracks.ts): step = baseSpeedKts x 12 s x simSpeed per second, follow the
waypoints and loop. packages/fixtures/simulation.json pins the parity.
"""

import asyncio
import json
import random
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, Self

import structlog
from pydantic import BaseModel, ConfigDict, Field, model_validator
from vtc_domain.models import AssetDomain, LatLon, NormalizedTrack
from vtc_domain.spatial import compute_bearing_deg, haversine_distance_nm, move_point_along_bearing

from vtc_worker.adapters import AdapterContext, Batch

log = structlog.get_logger("vtc_worker.simulator")
SEED_FLEET = Path(__file__).with_name("seed_fleet.json")  # `make fixtures`, from INITIAL_FLEET
MAX_TRACKS = 2000


class SimulatorConfig(BaseModel):
    """data_sources.config of a `simulator` source."""

    model_config = ConfigDict(extra="forbid")
    mode: Literal["seed", "synthetic"] = "seed"
    tracks: int = Field(default=500, ge=1, le=MAX_TRACKS)  # synthetic only
    bbox: tuple[float, float, float, float] = (6.0, 99.5, 13.5, 104.0)  # lat/lon min, lat/lon max
    tick_hz: float = Field(default=1.0, ge=0.1, le=10)
    sim_speed: float = Field(default=2, gt=0, le=10)  # web default 2 (its 1/2/5 speed button)
    seed: int | None = None  # synthetic only; set it for repeatable tracks

    @model_validator(mode="after")
    def valid_bbox(self) -> Self:
        lat_min, lon_min, lat_max, lon_max = self.bbox
        if not (-90 <= lat_min < lat_max <= 90 and -180 <= lon_min < lon_max <= 180):
            raise ValueError("bbox must be [lat_min, lon_min, lat_max, lon_max] within the globe")
        return self


@dataclass(slots=True)
class SimTrack:
    domain: AssetDomain
    identifier: str
    name: str
    lat: float
    lon: float
    heading: float
    waypoints: list[LatLon]
    wp_index: int
    speed_kts: float
    altitude_ft: float
    callsign: str | None = None
    nav_status: str | None = None
    destination: str | None = None

    def advance(self, step_nm: float) -> None:
        """apps/web/src/stores/tracks.ts advanceAsset, same operation order (fixture parity)."""
        wp = self.waypoints[self.wp_index]
        if haversine_distance_nm(self.lat, self.lon, wp[0], wp[1]) <= step_nm:
            self.lat, self.lon = wp
            self.wp_index = (self.wp_index + 1) % len(self.waypoints)
            nxt = self.waypoints[self.wp_index]
            self.heading = compute_bearing_deg(self.lat, self.lon, nxt[0], nxt[1])
        else:
            self.heading = compute_bearing_deg(self.lat, self.lon, wp[0], wp[1])
            self.lat, self.lon = move_point_along_bearing(self.lat, self.lon, self.heading, step_nm)


def seed_fleet() -> list[SimTrack]:
    return [
        SimTrack(
            domain=a["domain"],
            identifier=a["identifier"],
            name=a["name"],
            lat=a["lat"],
            lon=a["lon"],
            heading=a["headingDeg"],
            waypoints=[(p[0], p[1]) for p in a["waypoints"]],
            wp_index=a["waypointIndex"],
            speed_kts=a["baseSpeedKts"],
            altitude_ft=a["altitudeFt"],
            callsign=a["callsign"],
            nav_status=a["navStatus"],
            destination=a["destination"],
        )
        for a in json.loads(SEED_FLEET.read_text(encoding="utf-8"))
    ]


def synthetic_fleet(cfg: SimulatorConfig) -> list[SimTrack]:
    """N tracks looping over 4 random waypoints in the bbox; 1 in 5 is a helicopter."""
    rng = random.Random(cfg.seed)
    lat_min, lon_min, lat_max, lon_max = cfg.bbox

    def point() -> LatLon:
        return (rng.uniform(lat_min, lat_max), rng.uniform(lon_min, lon_max))

    tracks = []
    for i in range(cfg.tracks):
        heli = rng.random() < 0.2
        lat, lon = point()
        tracks.append(
            SimTrack(
                domain="helicopter" if heli else "vessel",
                identifier=f"5{i:05x}" if heli else f"9990{i:05d}",  # ICAO24 / MMSI, unlike seed
                name=f"SIM {'HELI' if heli else 'VESSEL'} {i:04d}",
                lat=lat,
                lon=lon,
                heading=0.0,
                waypoints=[point() for _ in range(4)],
                wp_index=0,
                speed_kts=rng.uniform(90, 140) if heli else rng.uniform(6, 20),
                altitude_ft=rng.uniform(500, 3000) if heli else 0.0,
            )
        )
    return tracks


class Simulation:
    def __init__(self, cfg: SimulatorConfig, source_id: str) -> None:
        self.source_id = source_id
        self.step_s = 12 * cfg.sim_speed / cfg.tick_hz  # web: 12 s x simSpeed per 1 s tick
        self.tracks = seed_fleet() if cfg.mode == "seed" else synthetic_fleet(cfg)

    def tick(self, ts: datetime) -> Batch:
        batch = []
        for t in self.tracks:
            t.advance(t.speed_kts * self.step_s / 3600)
            batch.append(
                NormalizedTrack(
                    source_id=self.source_id,
                    domain=t.domain,
                    identifier=t.identifier,
                    ts=ts,
                    lat=t.lat,
                    lon=t.lon,
                    speed_kts=t.speed_kts,
                    heading_deg=t.heading,
                    altitude_ft=t.altitude_ft,
                    callsign=t.callsign,
                    name=t.name,
                    nav_status=t.nav_status,
                    destination=t.destination,
                )
            )
        return batch


class SimulatorAdapter:
    kind = "simulator"

    async def run(self, ctx: AdapterContext) -> None:
        cfg = SimulatorConfig.model_validate(ctx.source.config)
        sim = Simulation(cfg, str(ctx.source.id))
        loop, interval, warned = asyncio.get_running_loop(), 1 / cfg.tick_hz, False
        next_at = loop.time()
        while True:
            ctx.emit(sim.tick(datetime.now(UTC)))
            next_at += interval  # absolute schedule: no drift from tick duration
            now = loop.time()
            if now >= next_at:  # late: skip the missed ticks, never burst to catch up
                skipped = int((now - next_at) // interval) + 1
                next_at += skipped * interval
                if not warned:
                    warned = True
                    log.warning("simulator_ticks_skipped", source=ctx.source.alias, skipped=skipped)
            await asyncio.sleep(next_at - now)
