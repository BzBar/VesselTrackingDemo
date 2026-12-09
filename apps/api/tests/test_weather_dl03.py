"""DL-03 /weather/waves and /weather/forecast on profile local (SQLite + fakeredis), upstream
mocked behind the real safe_fetch. No Docker."""

import uuid
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from api_settings import make_settings
from test_auth import client
from test_weather import Upstream, body, install
from vtc_api import weather
from vtc_api.app import create_app
from vtc_api.net.safe_fetch import EgressSettings


@pytest.fixture
async def local(tmp_path: Any) -> AsyncIterator[httpx.AsyncClient]:
    s = make_settings(
        app_profile="local",
        auth_mode="none",
        database_url=f"sqlite+aiosqlite:///{(tmp_path / 'v.db').as_posix()}",
        redis_url=f"fakeredis://{uuid.uuid4().hex}",
    )
    async with client(create_app(s)) as c:
        yield c


def is_marine(request: httpx.Request) -> bool:
    return request.headers["host"].startswith("marine")  # safe_fetch pins the IP in the URL


def cells(request: httpx.Request) -> int:
    return len(request.url.params["latitude"].split(","))


def marine_grid(request: httpx.Request) -> httpx.Response:
    items = [{"current": {"wave_height": 1.234, "wave_direction": 80.4, "wave_period": 6.26}}]
    return httpx.Response(200, json=items * cells(request))


HOURS = [1_800_000_000 + 3600 * i for i in range(120)]


def forecast_upstream(request: httpx.Request) -> httpx.Response:
    if is_marine(request):
        return httpx.Response(
            200,
            json={"hourly": {"time": HOURS, "wave_height": [1.234] * 120,
                             "wave_period": [6.26] * 120, "wave_direction": [200.4] * 120}},
        )  # fmt: skip
    return httpx.Response(
        200,
        json={"hourly": {"time": HOURS, "wind_speed_10m": [10.04] * 120,
                         "wind_gusts_10m": [15.0] * 120, "wind_direction_10m": [45.5] * 120,
                         "temperature_2m": [29.0] * 120, "precipitation": [0.0] * 119 + [None],
                         "weather_code": [61] * 120, "apparent_temperature": [33.04] * 120,
                         "is_day": [1] * 119 + [0]}},
    )  # fmt: skip


def test_local_egress_allows_open_meteo() -> None:
    allowed = EgressSettings().egress_allowlist
    assert {"api.open-meteo.com", "marine-api.open-meteo.com"} <= set(allowed)


async def test_waves_grid_shape_and_cache(local: httpx.AsyncClient) -> None:
    up = Upstream(marine_grid)
    install(local.app, up)  # type: ignore[attr-defined]
    got = (await local.get("/api/v1/weather/waves")).json()
    wind = got["rows"] * got["cols"]
    assert got["source"] == "open-meteo-marine-live" and len(got["points"]) == wind
    assert got["points"][0] | {"lat": 0, "lon": 0} == {
        "lat": 0, "lon": 0, "heightM": 1.23, "dirDeg": 80, "periodS": 6.3,
    }  # fmt: skip
    await local.get("/api/v1/weather/waves")
    assert up.calls == 1  # second answer from cache


@pytest.mark.parametrize("respond", [body(503, {}), body(200, {"x": 1})], ids=["http", "shape"])
async def test_waves_fallback(local: httpx.AsyncClient, respond: Any) -> None:
    install(local.app, Upstream(respond))  # type: ignore[attr-defined]
    got = (await local.get("/api/v1/weather/waves")).json()
    assert got["source"] == "fallback-sea-state" and len(got["points"]) == got["rows"] * got["cols"]


async def test_forecast_maps_five_days_and_caches_per_cell(local: httpx.AsyncClient) -> None:
    up = Upstream(forecast_upstream)
    install(local.app, up)  # type: ignore[attr-defined]
    r = await local.get("/api/v1/weather/forecast", params={"lat": 13.1234, "lon": 100.9049})
    got = r.json()
    assert (got["lat"], got["lon"], len(got["hours"])) == (13.1, 100.9, 120)
    assert got["hours"][0] == {
        "t": HOURS[0], "windKts": 10.0, "gustKts": 15.0, "windDirDeg": 46, "tempC": 29.0,
        "precipMm": 0.0, "waveHeightM": 1.23, "wavePeriodS": 6.3, "waveDirDeg": 200,
        "weatherCode": 61, "feelsC": 33.0, "isDay": True,
    }  # fmt: skip
    assert got["hours"][-1]["precipMm"] is None and got["hours"][-1]["isDay"] is False
    assert up.calls == 2  # forecast + marine
    await local.get("/api/v1/weather/forecast", params={"lat": 13.08, "lon": 100.86})
    assert up.calls == 2  # same 0.1 degree cell


async def test_forecast_land_point_has_no_waves(local: httpx.AsyncClient) -> None:
    def respond(request: httpx.Request) -> httpx.Response:
        if is_marine(request):
            return httpx.Response(400, json={"error": True})
        return forecast_upstream(request)

    install(local.app, Upstream(respond))  # type: ignore[attr-defined]
    hour = (await local.get("/api/v1/weather/forecast?lat=14&lon=101")).json()["hours"][0]
    assert hour["windKts"] == 10.0 and hour["waveHeightM"] is None and hour["waveDirDeg"] is None


@pytest.mark.parametrize(
    "q", ["lat=91&lon=100", "lat=13&lon=181", "lat=x&lon=1", "lat=13", "lat=nan&lon=1"]
)
async def test_forecast_validates_ranges(local: httpx.AsyncClient, q: str) -> None:
    up = Upstream(forecast_upstream)
    install(local.app, up)  # type: ignore[attr-defined]
    assert (await local.get(f"/api/v1/weather/forecast?{q}")).status_code == 422
    assert up.calls == 0


async def test_forecast_upstream_failure_is_a_clear_error(local: httpx.AsyncClient) -> None:
    install(local.app, Upstream(body(500, {})))  # type: ignore[attr-defined]
    r = await local.get("/api/v1/weather/forecast?lat=13.1&lon=100.9")
    assert r.status_code == 502
    assert "weather_forecast_unavailable" in r.text


@pytest.mark.parametrize(
    ("respond", "queries", "statuses", "calls"),
    [
        (forecast_upstream, ["lat=3&lon=100", "lat=13&lon=120"], [422, 422], 0),  # outside bounds
        (forecast_upstream, ["lat=inf&lon=100", "lat=nan&lon=100"], [422, 422], 0),
        (forecast_upstream, ["lat=13.01&lon=100.0", "lat=12.96&lon=100.04"], [200, 200], 2),
        (
            forecast_upstream,
            ["lat=7&lon=100", "lat=8&lon=100", "lat=9&lon=100"],
            [200, 200, 429],
            4,
        ),
        (body(500, {}), ["lat=13&lon=100"] * 3, [502, 502, 502], 1),  # failure cached
    ],
    ids=["bounds", "inf-nan", "0.1-cell-shared", "global-cap", "failure-cache"],
)
async def test_forecast_abuse_guards(
    local: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    respond: Any,
    queries: list[str],
    statuses: list[int],
    calls: int,
) -> None:
    monkeypatch.setattr(weather, "FORECAST_MISSES_PER_MIN", 2)
    up = Upstream(respond)
    install(local.app, up)  # type: ignore[attr-defined]
    got = [(await local.get(f"/api/v1/weather/forecast?{q}")).status_code for q in queries]
    assert (got, up.calls) == (statuses, calls)
