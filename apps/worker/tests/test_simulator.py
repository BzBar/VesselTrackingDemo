"""Simulator adapter (T-202): web parity via fixture, synthetic mode, config, scheduling, perf."""

import asyncio
import json
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
import structlog.testing
from pydantic import ValidationError
from test_supervisor import source
from vtc_worker.adapters import AdapterContext, TrackQueue
from vtc_worker.simulator import Simulation, SimulatorAdapter, SimulatorConfig

FIXTURE = Path(__file__).parents[3] / "packages/fixtures/simulation.json"
TS = datetime(2026, 1, 1, tzinfo=UTC)


def test_seed_fleet_moves_exactly_like_the_web_simulation() -> None:
    fixture = json.loads(FIXTURE.read_text())
    sim = Simulation(SimulatorConfig(sim_speed=fixture["simSpeed"]), "src")
    snapshots = {s["tick"]: s["tracks"] for s in fixture["ticks"]}
    for tick in range(1, max(snapshots) + 1):
        batch = sim.tick(TS)
        if tick in snapshots:
            assert len(batch) == len(snapshots[tick]) == 14
            for got, want in zip(sim.tracks, snapshots[tick], strict=True):
                assert got.lat == pytest.approx(want["lat"], abs=1e-6)
                assert got.lon == pytest.approx(want["lon"], abs=1e-6)
                assert got.heading == pytest.approx(want["headingDeg"], abs=1e-6)
                assert got.wp_index == want["waypointIndex"]


def test_seed_batch_carries_the_fleet_identity() -> None:
    first = Simulation(SimulatorConfig(), "src-1").tick(TS)[0]
    assert (first.source_id, first.domain, first.identifier, first.name) == (
        "src-1", "vessel", "567041200", "MV Siam Supply I",
    )  # fmt: skip
    assert first.ts == TS and first.speed_kts == 12.4


def synthetic(**kw: Any) -> Simulation:
    cfg = {"mode": "synthetic", "tracks": 300, "seed": 7, "bbox": [6, 99.5, 13.5, 104]} | kw
    return Simulation(SimulatorConfig.model_validate(cfg), "src")


def test_synthetic_is_deterministic_per_seed_and_stays_in_its_bbox() -> None:
    a, b, c = synthetic(), synthetic(), synthetic(seed=8)
    for _ in range(200):
        ta, tb, tc = a.tick(TS), b.tick(TS), c.tick(TS)
    assert ta == tb and ta != tc
    assert len(ta) == 300 and len({t.identifier for t in ta}) == 300
    assert {t.domain for t in ta} == {"vessel", "helicopter"}
    # Great-circle legs between bbox corners bulge slightly poleward: small tolerance.
    assert all(6 - 0.05 <= t.lat <= 13.5 + 0.05 and 99.5 <= t.lon <= 104 for t in ta)


@pytest.mark.parametrize(
    "config",
    [
        {"mode": "synthetic", "tracks": 2001},
        {"mode": "synthetic", "tracks": 0},
        {"tick_hz": 0},
        {"tick_hz": 11},
        {"sim_speed": 0},
        {"bbox": [13.5, 99.5, 6, 104]},  # lat_min > lat_max
        {"bbox": [6, 99.5, 95, 104]},
        {"mode": "replay"},
        {"unknown": 1},
    ],
)
def test_invalid_config_is_rejected(config: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        SimulatorConfig.model_validate(config)


def ctx(config: dict[str, Any], queue_size: int = 1000) -> tuple[AdapterContext, TrackQueue]:
    queue = TrackQueue(queue_size)
    return AdapterContext(source("simulator", config=config), queue), queue


async def test_emits_one_batch_per_tick_and_stops_promptly_on_cancel() -> None:
    context, queue = ctx({"mode": "synthetic", "tracks": 25, "seed": 1, "tick_hz": 10})
    task = asyncio.create_task(SimulatorAdapter().run(context))
    first = await asyncio.wait_for(queue.get(), 1)
    await asyncio.sleep(0.25)
    assert len(first) == 25
    assert 2 <= queue.qsize() <= 4  # ~10 Hz, no catch-up burst
    start = time.monotonic()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert time.monotonic() - start < 0.1


async def test_bad_config_raises_so_the_supervisor_reports_it() -> None:
    context, _ = ctx({"tick_hz": 0})
    with pytest.raises(ValidationError):
        await SimulatorAdapter().run(context)


def test_2000_tracks_tick_well_under_a_second() -> None:
    sim = synthetic(tracks=2000)
    worst = 0.0
    for _ in range(10):
        start = time.process_time()
        assert len(sim.tick(datetime.now(UTC))) == 2000
        worst = max(worst, time.process_time() - start)
    print(f"2000-track tick: worst CPU {worst * 1000:.1f} ms")
    assert worst < 0.2


async def test_late_ticks_are_skipped_not_burst_and_logged_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real, calls = Simulation.tick, 0

    def slow_first_two(self: Simulation, ts: datetime) -> Any:
        nonlocal calls
        calls += 1
        if calls <= 2:
            time.sleep(0.35)  # blocks the loop: ~3 ticks at 10 Hz missed, twice
        return real(self, ts)

    monkeypatch.setattr(Simulation, "tick", slow_first_two)
    context, queue = ctx({"mode": "synthetic", "tracks": 5, "seed": 1, "tick_hz": 10})
    with structlog.testing.capture_logs() as logs:
        task = asyncio.create_task(SimulatorAdapter().run(context))
        await asyncio.sleep(1.0)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    # 0.7 s blocked + ~0.3 s at 10 Hz: about 2 + 3 batches, not the 10 a catch-up would send.
    assert 3 <= queue.qsize() <= 7
    assert [e["event"] for e in logs] == ["simulator_ticks_skipped"]
