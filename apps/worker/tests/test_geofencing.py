"""Geofence evaluator (T-208) without I/O: same alerts and presence as the T-003 fixtures
(packages/fixtures/geofence_scenarios.json, generated from the TS engine), prefilter edges, perf."""

import json
import math
import random
import re
import statistics
import time
from pathlib import Path
from typing import Any

import pytest
import shapely
from vtc_domain.geofence import ZonePresenceState, evaluate_geofences
from vtc_domain.models import (
    CircleGeometry,
    GeofenceRuleType,
    GeofenceZone,
    PolygonGeometry,
    TrackAsset,
)
from vtc_domain.spatial import is_point_inside_geometry, move_point_along_bearing
from vtc_worker.geofencing import Rules, decode, encode, envelope, evaluate

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "fixtures"
DATA: dict[str, Any] = json.loads((FIXTURES / "geofence_scenarios.json").read_text("utf-8"))


def step_assets(step: dict[str, Any]) -> list[TrackAsset]:
    return [TrackAsset.model_validate({**DATA["assets"][u["ref"]], **u}) for u in step["assets"]]


# DL-14: by_type / by_group are fleet / vessel type rule ids now (the TS-made fixtures are legacy)
SCENARIOS = [
    s
    for s in DATA["scenarios"]
    if not {"by_type", "by_group"} & {r["targetMode"] for r in s["rules"]}
]


@pytest.mark.parametrize("scenario", SCENARIOS, ids=lambda s: s["name"])
def test_fixture_scenarios_give_the_engines_alerts_and_presence(scenario: dict[str, Any]) -> None:
    rules = Rules([GeofenceZone.model_validate(r) for r in scenario["rules"]])
    presence: dict[str, ZonePresenceState] = {}
    for step in scenario["steps"]:
        alerts, _ = evaluate(rules, step_assets(step), presence, step["nowMs"])
        for a in alerts:
            assert re.fullmatch(rf"alt-{step['nowMs']}-{a.rule_id}-{a.asset_id}-\w{{4}}", a.id)
        assert [a.model_dump(by_alias=True, exclude={"id"}) for a in alerts] == step["alerts"]
        assert {k: v.model_dump(by_alias=True) for k, v in presence.items()} == step["presence"]


def test_presence_round_trips_and_bad_values_are_skipped() -> None:
    s = ZonePresenceState(inside=True, entered_at_ms=1767225601000, last_alert_at_ms=5)
    assert decode(encode(s)) == s
    assert decode("garbage") is None and decode("1,x,2") is None


@pytest.mark.parametrize(
    "center", [(10.0, 101.0), (0.0, 0.0), (84.0, 20.0), (-60.0, 179.9), (89.5, 0.0)]
)
def test_circle_envelope_holds_every_point_the_engine_counts_inside(
    center: tuple[float, float],
) -> None:
    circle = CircleGeometry(kind="circle", center=center, radius_nm=120)
    box = envelope(circle)
    for bearing in range(0, 360, 5):
        for frac in (0.5, 0.999):
            lat, lon = move_point_along_bearing(*center, bearing, 120 * frac)
            lon = (lon + 180) % 360 - 180  # feeds report lon within ±180
            assert is_point_inside_geometry(lat, lon, circle)
            assert box.covers(shapely.Point(lon, lat)), (bearing, frac)


def fleet(n: int, rng: random.Random) -> list[TrackAsset]:
    base = DATA["assets"]["A"]
    return [
        TrackAsset.model_validate(
            {
                **base,
                "id": f"vessel:{i}",
                "identifier": str(i),
                "lat": rng.uniform(5, 14),
                "lon": rng.uniform(98, 106),
                "speedKts": rng.uniform(0, 25),
            }
        )  # fmt: skip
        for i in range(n)
    ]


def zones(n: int, rng: random.Random) -> list[GeofenceZone]:
    out = []
    kinds: list[GeofenceRuleType] = [
        "exclusion_breach",
        "entry_exit",
        "speed_limit",
        "loiter_limit",
    ]
    for i in range(n):
        lat, lon = rng.uniform(6, 13), rng.uniform(99, 105)
        if i % 2:
            geometry: Any = CircleGeometry(
                kind="circle", center=(lat, lon), radius_nm=rng.uniform(5, 40)
            )
        else:
            ring = [
                move_point_along_bearing(lat, lon, b, rng.uniform(10, 40))
                for b in range(0, 360, 30)
            ]
            geometry = PolygonGeometry(kind="polygon", rings=[[*ring, ring[0]]])
        out.append(
            GeofenceZone(
                id=f"z{i}",
                name=f"Zone {i}",
                description="",
                geometry=geometry,
                source="drawn",
                rule_type=kinds[i % 4],
                target_mode="all",
                target_values=[],
                max_speed_kts=12,
                max_loiter_minutes=0.05,
                severity="warning",
                enabled=True,
                color="#ff0000",
            )  # fmt: skip
        )
    return out


def test_prefilter_matches_the_unfiltered_engine_on_a_moving_fleet() -> None:
    rng = random.Random(7)
    rules, assets = zones(20, rng), fleet(300, rng)
    mine: dict[str, ZonePresenceState] = {}
    plain: dict[str, ZonePresenceState] = {}
    t0 = 1767225600000
    for tick in range(40):
        for a in assets:
            a.lat, a.lon = move_point_along_bearing(a.lat, a.lon, a.heading_deg + tick, 3)
        got, _ = evaluate(Rules(rules), assets, mine, t0 + tick * 10_000)
        want = evaluate_geofences(assets, rules, plain, t0 + tick * 10_000)
        strip = {"id"}
        assert [a.model_dump(exclude=strip) for a in got] == [
            a.model_dump(exclude=strip) for a in want
        ]
        assert mine == plain
    assert any(s.inside for s in mine.values())


def run_perf(ticks: int) -> list[float]:
    rng = random.Random(1)
    rules, assets = Rules(zones(50, rng)), fleet(2000, rng)
    presence: dict[str, ZonePresenceState] = {}
    took = []
    for tick in range(ticks):
        for a in assets:
            a.lat, a.lon = move_point_along_bearing(a.lat, a.lon, a.heading_deg, 0.3)
        start = time.perf_counter()
        evaluate(rules, assets, presence, 1767225600000 + tick * 1000)
        took.append(time.perf_counter() - start)
    return took


def p95(values: list[float]) -> float:
    return statistics.quantiles(values, n=20)[-1]


def test_2000_tracks_x_50_zones_evaluate_fast() -> None:
    took = run_perf(20)
    print(f"geofence eval 2k x 50: p50 {statistics.median(took) * 1000:.0f} ms, "
          f"p95 {p95(took) * 1000:.0f} ms")  # fmt: skip
    assert p95(took) < 5.0  # loose in CI; `make test-load` checks the 1 s tick budget


@pytest.mark.load
def test_load_2000_tracks_x_50_zones_p95_under_1s() -> None:
    took = run_perf(60)
    print(f"geofence eval 2k x 50: p95 {p95(took) * 1000:.0f} ms")
    assert p95(took) < 1.0 and not math.isnan(p95(took))
