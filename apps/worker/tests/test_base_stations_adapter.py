"""Base station health adapter (DL-11) against a fake station API behind the real safe_fetch: it
writes the station list to Redis with a TTL, emits no tracks and reports errors like SIMS."""

import asyncio
import json
from typing import Any

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from test_free_feeds import Clock, public_ip
from test_sims_adapter import EGRESS, SIMS, World
from test_supervisor import settle, source
from vtc_api.base_stations import KEY
from vtc_worker.adapters import AdapterContext, TrackQueue
from vtc_worker.base_stations import BaseStationAdapter

ROWS = [
    {"LocationId": "55", "Location": "MAWC", "LastUpdate": "2026-12-09T22:05:59-06:00",
     "AgeMins": -1, "IsBad": False, "Active": True},
    {"LocationId": "58", "Location": "HL106", "LastUpdate": "2025-09-16T00:04:30-05:00",
     "AgeMins": -647882, "IsBad": False, "Active": False},
]  # fmt: skip


def adapter(world: World) -> BaseStationAdapter:
    return BaseStationAdapter(
        transport=httpx.MockTransport(world), resolver=public_ip, sleep=world.clock.sleep,
        clock=world.clock,
    )  # fmt: skip


async def run(world: World, redis: Any, polls: int = 1, **kw: Any) -> AdapterContext:
    src = source("base_station_health", endpoint_url=SIMS, config={}, **kw)
    ctx = AdapterContext(src, TrackQueue(100), EGRESS, redis=redis)
    task = asyncio.create_task(adapter(world).run(ctx))
    await settle(lambda: len(world.sims_times) >= polls or task.done(), steps=2000)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    return ctx


async def test_a_poll_stores_active_stations_with_a_ttl_and_emits_no_tracks() -> None:
    world, redis = World(Clock()), FakeAsyncRedis(decode_responses=True)
    world.body = ROWS
    ctx = await run(world, redis, polls=2)
    key = f"{KEY}{ctx.source.id}"
    held = json.loads(await redis.get(key) or "")
    assert [(s["name"], s["status"]) for s in held["stations"]] == [("MAWC", "green")]
    assert 0 < await redis.ttl(key) <= 180  # 3 polls of the 60 s default
    assert world.sims_times[1] - world.sims_times[0] == 60.0 and world.sims_auth[0] is None
    assert ctx._queue.qsize() == 0 and ctx.last_ok_at is not None


async def test_the_poll_interval_floor_is_10_seconds() -> None:
    world, redis = World(Clock()), FakeAsyncRedis(decode_responses=True)
    ctx = await run(world, redis, poll_interval_s=5)
    assert world.sims_times == [] and ctx.last_ok_at is None


async def test_a_payload_that_is_not_an_array_is_malformed() -> None:
    world, redis = World(Clock()), FakeAsyncRedis(decode_responses=True)
    world.body = {"not": "a list"}
    src = source("base_station_health", endpoint_url=SIMS, config={})
    ctx = AdapterContext(src, TrackQueue(10), EGRESS, redis=redis)
    with pytest.raises(Exception, match="malformed_payload"):
        await adapter(world).run(ctx)
    assert await redis.keys("*") == []
