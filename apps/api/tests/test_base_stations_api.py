"""Base station health (DL-11) on profile local: the source kind, its Test button and
GET /api/v1/base-stations, with a fake station API behind the real safe_fetch."""

import json
from pathlib import Path
from typing import Any

from test_sims_source import API, World, app_client
from vtc_api.base_stations import KEY

ROWS = [
    {"LocationId": "55", "Location": "MAWC", "LastUpdate": "2026-12-09T22:05:59-06:00",
     "AgeMins": -1, "IsBad": False, "Active": True},
    {"LocationId": "58", "Location": "HL106", "LastUpdate": "2025-09-16T00:04:30-05:00",
     "AgeMins": -647882, "IsBad": False, "Active": False},
]  # fmt: skip
BODY: dict[str, Any] = {
    "alias": "stations", "adapter_kind": "base_station_health", "domain": "vessel",
    "endpoint_url": f"{API}/v", "config": {},
}  # fmt: skip


async def test_the_kind_needs_an_endpoint_and_a_10_second_poll_floor(tmp_path: Path) -> None:
    async with app_client(tmp_path, World()) as c:
        for bad in ({"endpoint_url": None}, {"poll_interval_s": 5}):
            r = await c.post("/api/v1/sources", json=BODY | bad)
            assert r.status_code == 422, bad
        ok = await c.post("/api/v1/sources", json=BODY | {"poll_interval_s": 10})
        assert ok.status_code == 201


async def test_test_button_counts_active_stations_and_shows_no_raw_body(tmp_path: Path) -> None:
    world = World()
    world.rows = ROWS
    async with app_client(tmp_path, world) as c:
        sid = (await c.post("/api/v1/sources", json=BODY)).json()["id"]
        r = await c.post(f"/api/v1/sources/{sid}/test")
        assert r.status_code == 200
        body = r.json()
        assert (body["adapterType"], body["count"]) == ("base_station_health", 1)
        assert body["sample"] == []
        assert body["stations"][0]["name"] == "MAWC"


async def test_the_endpoint_merges_the_stored_lists_sorted_by_name(tmp_path: Path) -> None:
    async with app_client(tmp_path, World()) as c:
        empty = await c.get("/api/v1/base-stations")
        assert empty.json() == {"stations": [], "updatedAt": None}
        redis = c._transport.app.state.redis
        st = {"lastUpdate": "2026-12-09T22:05:59+00:00", "ageMins": 1, "status": "green"}
        lists = (
            ("a", "ZED", "2026-12-09T22:07:00+00:00"),
            ("b", "ABC", "2026-12-09T22:06:00+00:00"),
        )
        for sid, name, at in lists:
            value = {"stations": [{"id": sid, "name": name, **st}], "updatedAt": at}
            await redis.set(f"{KEY}{sid}", json.dumps(value), ex=60)
        await redis.set(f"{KEY}junk", "not json")  # skipped
        body = (await c.get("/api/v1/base-stations")).json()
        assert [s["name"] for s in body["stations"]] == ["ABC", "ZED"]
        assert body["updatedAt"] == "2026-12-09T22:07:00+00:00"
