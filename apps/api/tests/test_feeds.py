"""Demo AIS feed (T-110): map:view, dev simulator only. Needs Docker (testcontainers)."""

from typing import Any

import pytest
from api_settings import make_settings
from test_auth import (  # pytest fixtures: see per-file-ignores
    client,
    error,
    login,
    pg_url,
    redis_server,
    redis_url,
    settings,
)
from test_rbac import add_user
from vtc_api.app import create_app
from vtc_api.feeds import demo_ais

pytestmark = pytest.mark.integration
DEMO = "/api/v1/feeds/demo-ais"


def test_generator_gives_three_gulf_vessels() -> None:
    tracks = demo_ais()
    assert [t.identifier for t in tracks] == ["567901100", "567902200", "567903300"]
    assert {t.domain for t in tracks} == {"vessel"}
    assert (tracks[0].lat, tracks[0].lon, tracks[0].callsign) == (11.82, 101.44, "HSZ110")


@pytest.mark.parametrize("role", ["viewer", "system_admin"])
async def test_any_map_viewer_gets_snake_case_tracks(
    settings: dict[str, Any], pg_url: str, role: str
) -> None:
    async with client(create_app(make_settings(**settings, feature_simulator=True))) as c:
        assert error(await c.get(DEMO))[0] == 401
        await login(c, await add_user(pg_url, role))
        r = await c.get(DEMO)
    assert r.status_code == 200
    body = r.json()
    assert (body["ok"], body["adapterType"], body["count"]) == (True, "ais_demo", 3)
    assert body["sample"][0]["speed_kts"] == 13.1


async def test_no_map_view_is_403(settings: dict[str, Any], pg_url: str) -> None:
    async with client(create_app(make_settings(**settings, feature_simulator=True))) as c:
        await login(c, await add_user(pg_url))  # no roles
        assert error(await c.get(DEMO))[0] == 403


async def test_404_when_simulator_off(settings: dict[str, Any], pg_url: str) -> None:
    async with client(create_app(make_settings(**settings, feature_simulator=False))) as c:
        await login(c, await add_user(pg_url, "viewer"))
        assert error(await c.get(DEMO))[0] == 404
