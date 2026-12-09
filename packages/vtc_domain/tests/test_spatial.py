"""Shared fixtures from packages/fixtures, generated from apps/web/src/utils/spatialMath.ts.

Tolerance: distances (km, nm), bearings (deg), moved points (deg), centers (deg) and wind
(kts) abs 1e-9; areas rel 1e-9 (sq km reach 1e8); booleans and strings exact.
"""

from typing import Any

import pytest
from conftest import FIXTURES, load
from vtc_domain.models import GeofenceGeometryAdapter, WindGridPayload
from vtc_domain.spatial import (
    compute_bearing_deg,
    compute_polygon_area_sq_km,
    format_coord_pair,
    format_coordinate,
    get_geometry_center,
    haversine_distance_km,
    haversine_distance_nm,
    is_point_inside_geometry,
    move_point_along_bearing,
    sample_wind_at,
)

ABS = 1e-9


def cases(name: str) -> list[dict[str, Any]]:
    data: list[dict[str, Any]] = load(name)
    assert data, name
    return data


def test_every_fixture_file_is_consumed() -> None:
    consumed = {
        "areas.json",
        "bearings.json",
        "coord_formats.json",
        "dev_seed.json",  # vtc_api.db.seed, covered by apps/api/tests/test_db.py
        "distances.json",
        "geofence_scenarios.json",
        "geometry_centers.json",
        "moves.json",
        "normalizers.json",
        "point_in_geometry.json",
        "simulation.json",  # web seed-fleet ticks, apps/worker/tests/test_simulator.py
        "weather.json",  # legacy /api/weather/* contract, apps/api/tests/test_weather.py
        "wind.json",
    }
    assert {p.name for p in FIXTURES.glob("*.json")} == consumed


@pytest.mark.parametrize("c", cases("distances.json"))
def test_distance(c: dict[str, Any]) -> None:
    args = (c["lat1"], c["lon1"], c["lat2"], c["lon2"])
    assert haversine_distance_km(*args) == pytest.approx(c["km"], rel=0, abs=ABS)
    assert haversine_distance_nm(*args) == pytest.approx(c["nm"], rel=0, abs=ABS)


@pytest.mark.parametrize("c", cases("bearings.json"))
def test_bearing(c: dict[str, Any]) -> None:
    got = compute_bearing_deg(c["lat1"], c["lon1"], c["lat2"], c["lon2"])
    assert got == pytest.approx(c["deg"], rel=0, abs=ABS)


@pytest.mark.parametrize("c", cases("moves.json"))
def test_move(c: dict[str, Any]) -> None:
    got = move_point_along_bearing(c["lat"], c["lon"], c["bearingDeg"], c["distanceNm"])
    assert got == pytest.approx(tuple(c["result"]), rel=0, abs=ABS)


@pytest.mark.parametrize("c", cases("point_in_geometry.json"), ids=lambda c: c["name"])
def test_point_in_geometry(c: dict[str, Any]) -> None:
    geometry = GeofenceGeometryAdapter.validate_python(c["geometry"])
    assert is_point_inside_geometry(c["lat"], c["lon"], geometry) is c["inside"]


@pytest.mark.parametrize("c", cases("geometry_centers.json"))
def test_geometry_center(c: dict[str, Any]) -> None:
    geometry = GeofenceGeometryAdapter.validate_python(c["geometry"])
    assert get_geometry_center(geometry) == pytest.approx(tuple(c["center"]), rel=0, abs=ABS)


@pytest.mark.parametrize("c", cases("areas.json"), ids=lambda c: c["name"])
def test_area(c: dict[str, Any]) -> None:
    ring = [tuple(p) for p in c["ring"]]
    assert compute_polygon_area_sq_km(ring) == pytest.approx(c["sqKm"], rel=1e-9, abs=ABS)


@pytest.mark.parametrize("c", cases("coord_formats.json"))
def test_coord_format(c: dict[str, Any]) -> None:
    if c["format"] == "pair":
        assert format_coord_pair(c["lat"], c["lon"]) == c["text"]
    else:
        assert format_coordinate(c["lat"], c["lon"], c["format"]) == c["text"]


@pytest.mark.parametrize("c", cases("wind.json"))
def test_wind(c: dict[str, Any]) -> None:
    grid = None if c["grid"] is None else WindGridPayload.model_validate(c["grid"])
    got = sample_wind_at(grid, c["lat"], c["lon"], c["altitudeMode"])
    want = c["result"]
    if want is None:
        assert got is None
        return
    assert got is not None
    assert (got.u, got.v, got.speed_kts) == pytest.approx(
        (want["u"], want["v"], want["speedKts"]), rel=0, abs=ABS
    )
    assert got.dir_deg == want["dirDeg"]
