"""opensky / adsb_v2 adapters against a mocked provider, through the real safe_fetch (no Docker).
Time is a fake clock: the adapters' and the supervisor's sleeps advance it instantly."""

import asyncio
import uuid
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from test_supervisor import settle, source
from vtc_api.net.safe_fetch import EgressSettings
from vtc_worker.adapters import (
    AdapterContext,
    MemoryDeadlines,
    Source,
    TrackAdapter,
    TrackQueue,
    deadline_key,
)
from vtc_worker.free_feeds import MAX_BYTES, AdsbV2Adapter, FreeFeedAdapter, OpenSkyAdapter
from vtc_worker.supervisor import Supervisor

EGRESS = EgressSettings(egress_allowlist=["opensky-network.org", "api.adsb.lol"])
OPENSKY = {
    "time": 1,
    "states": [
        ["8851aa", "THA123  ", "Thailand", 1, 1, 100.5, 13.7, 1000.0, False, 100.0, 90.0],
        ["8851bb", "OUT1", "Laos", 1, 1, 102.6, 21.0, 1000.0, False, 100.0, 90.0],  # off bbox
    ],
}
ADSB = {"ac": [{"hex": "8851cc", "flight": "HS1 ", "lat": 9.5, "lon": 101.3, "gs": 120}]}
Handler = Callable[[httpx.Request], httpx.Response]


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    async def sleep(self, seconds: float) -> None:
        self.t += max(0.0, seconds)
        await asyncio.sleep(0)


class Provider:
    """Mock upstream: answers from `responses` in turn (last one repeats), records request times."""

    def __init__(self, clock: Clock, *responses: httpx.Response) -> None:
        self.clock, self.responses = clock, list(responses)
        self.requests: list[httpx.Request] = []
        self.times: list[float] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        self.times.append(self.clock())
        r = self.responses.pop(0) if len(self.responses) > 1 else self.responses[0]
        # fresh raw stream each time, like a real transport (content= is pre-read)
        return httpx.Response(r.status_code, headers=r.headers, stream=httpx.ByteStream(r.content))


async def public_ip(host: str, port: int) -> list[str]:
    return ["93.184.216.34"]


def adapter_class(base: type[FreeFeedAdapter], provider: Provider) -> type[TrackAdapter]:
    class Mocked(base):  # type: ignore[valid-type,misc]
        def __init__(self) -> None:
            transport = httpx.MockTransport(provider)
            super().__init__(
                transport=transport, resolver=public_ip, sleep=provider.clock.sleep,
                clock=provider.clock,
            )  # fmt: skip

    return Mocked


def feed(kind: str = "opensky", **kw: Any) -> Source:
    return source(kind, domain="helicopter", **kw)


def ok(body: object) -> httpx.Response:
    return httpx.Response(200, json=body)


async def run_until(
    base: type[FreeFeedAdapter], src: Source, provider: Provider, requests: int, **ctx_kw: Any
) -> AdapterContext:
    ctx = AdapterContext(src, TrackQueue(100), EGRESS, **ctx_kw)
    task = asyncio.create_task(adapter_class(base, provider)().run(ctx))
    await settle(lambda: len(provider.requests) >= requests or task.done(), steps=2000)
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    return ctx


def drain(ctx: AdapterContext) -> list[list[str]]:
    q = ctx._queue
    return [[t.identifier for t in q.get_nowait()] for _ in range(q.qsize())]


async def test_opensky_polls_bbox_at_its_interval_and_emits_one_batch_per_poll() -> None:
    clock = Clock()
    provider = Provider(clock, ok(OPENSKY))
    ctx = await run_until(OpenSkyAdapter, feed(poll_interval_s=30), provider, requests=3)
    assert provider.times[:3] == [1000.0, 1030.0, 1060.0]
    url = provider.requests[0].url
    assert provider.requests[0].headers["host"] == "opensky-network.org"
    assert (url.path, dict(url.params)) == (
        "/api/states/all",
        {"lamin": "5.5", "lomin": "96.5", "lamax": "20.5", "lomax": "106.0"},
    )
    assert drain(ctx)[:2] == [["8851aa"], ["8851aa"]]  # 21.0 N is outside the Thailand box
    assert ctx.last_ok_at is not None


async def test_adsb_v2_polls_the_bbox_centre_and_honours_endpoint_url() -> None:
    clock = Clock()
    provider = Provider(clock, ok(ADSB))
    cfg = {"bbox": [8.0, 100.0, 11.0, 102.0]}
    ctx = await run_until(AdsbV2Adapter, feed("adsb_v2", config=cfg), provider, requests=2)
    assert provider.requests[0].headers["host"] == "api.adsb.lol"
    assert (
        provider.requests[0].url.path == "/v2/point/9.5/101.0/108"
    )  # centre to corner: 90 NM x 59 NM
    assert provider.times[1] - provider.times[0] == 60  # default interval
    assert drain(ctx)[0] == ["8851cc"]

    provider = Provider(clock, ok(ADSB))
    src = feed("adsb_v2", endpoint_url="https://api.adsb.lol/v2/point/9.5/101.3/250")
    await run_until(AdsbV2Adapter, src, provider, requests=1)
    assert provider.requests[0].url.path == "/v2/point/9.5/101.3/250"


async def test_empty_sky_is_a_healthy_poll() -> None:
    provider = Provider(Clock(), ok({"time": 1, "states": None}))
    ctx = await run_until(OpenSkyAdapter, feed(), provider, requests=1)
    assert ctx.last_ok_at is not None and drain(ctx) == []


@pytest.mark.parametrize(
    ("src", "message"),
    [
        (feed(poll_interval_s=9), "poll_interval_s must be >= 10 s for opensky"),
        (feed("adsb_v2", poll_interval_s=4), "poll_interval_s must be >= 5 s for adsb_v2"),
        (feed(config={"apikey": "x"}), "Extra inputs are not permitted"),
        (feed(config={"bbox": [10, 100, 5, 101]}), "bbox must be"),
        (feed(config={"auto_off_minutes": 0}), "greater than 0"),
    ],
)
async def test_bad_config_fails_before_any_request(src: Source, message: str) -> None:
    provider = Provider(Clock(), ok(OPENSKY))
    base = AdsbV2Adapter if src.adapter_kind == "adsb_v2" else OpenSkyAdapter
    with pytest.raises(ValueError, match=message):
        await adapter_class(base, provider)().run(AdapterContext(src, TrackQueue(1), EGRESS))
    assert provider.requests == []


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(200, content=b"<html>"), "FeedError: malformed_payload"),
        (ok({"unexpected": []}), "FeedError: malformed_payload"),
        (ok([1, 2]), "FeedError: malformed_payload"),
        (httpx.Response(502), "FeedError: http_502"),
        (httpx.Response(401), "FeedError: http_401"),
        (httpx.Response(200, content=b" " * (MAX_BYTES + 1)), "SafeFetchError: response_too_large"),
    ],
)
async def test_upstream_errors_reach_health_as_typed_errors(
    response: httpx.Response, error: str
) -> None:
    clock = Clock()
    provider = Provider(clock, response)
    statuses: list[str | None] = []

    async def report(sid: uuid.UUID, state: str, ok_at: Any, err: str | None) -> None:
        statuses.append(err)

    registry = {"opensky": adapter_class(OpenSkyAdapter, provider)}
    sup = Supervisor(registry, TrackQueue(10), report, egress=EGRESS, sleep=clock.sleep)
    await sup.reconcile([feed()])
    await settle(lambda: len(statuses) >= 1)
    await sup.stop_all()
    assert statuses[0] == error


async def test_429_waits_for_retry_after_and_never_polls_in_a_tight_loop() -> None:
    clock = Clock()
    limited = httpx.Response(429, headers={"X-Rate-Limit-Retry-After-Seconds": "300"})
    provider = Provider(clock, limited, limited, limited, ok(OPENSKY))
    statuses: list[str | None] = []

    async def report(sid: uuid.UUID, state: str, ok_at: Any, err: str | None) -> None:
        statuses.append(err)

    registry = {"opensky": adapter_class(OpenSkyAdapter, provider)}
    sup = Supervisor(registry, TrackQueue(10), report, egress=EGRESS, sleep=clock.sleep)
    await sup.reconcile([feed(poll_interval_s=10)])
    await settle(lambda: len(provider.times) >= 5, steps=5000)
    await sup.stop_all()
    gaps = [b - a for a, b in zip(provider.times, provider.times[1:], strict=False)]
    assert gaps[:3] == [300, 300, 300] and gaps[3] == 10  # back to the interval after data
    assert statuses[0] == "FeedError: rate_limited (HTTP 429), retry in 300 s"


async def test_retry_after_is_bounded_and_5xx_backs_off_exponentially() -> None:
    clock = Clock()
    provider = Provider(clock, httpx.Response(503, headers={"Retry-After": "999999"}))
    ctx = await run_until(OpenSkyAdapter, feed(), provider, requests=1)
    assert await ctx.deadline("next_poll_at") == 1000 + 3600

    provider = Provider(clock, httpx.Response(502))
    registry = {"opensky": adapter_class(OpenSkyAdapter, provider)}

    async def report(*_: Any) -> None:
        return None

    sup = Supervisor(
        registry, TrackQueue(10), report, egress=EGRESS, sleep=clock.sleep, jitter=lambda: 1.0
    )
    await sup.reconcile([feed(poll_interval_s=10)])
    await settle(lambda: len(provider.times) >= 9, steps=5000)
    await sup.stop_all()
    gaps = [b - a for a, b in zip(provider.times, provider.times[1:], strict=False)]
    # never under the interval; the supervisor's 1, 2, 4 ... 60 s backoff takes over above it
    assert gaps[:8] == [10, 10, 10, 10, 16, 32, 60, 60]


async def test_toggle_on_emits_within_one_poll_and_off_stops_polling() -> None:
    clock = Clock()
    provider = Provider(clock, ok(OPENSKY))
    queue = TrackQueue(10)

    async def report(*_: Any) -> None:
        return None

    registry = {"opensky": adapter_class(OpenSkyAdapter, provider)}
    sup = Supervisor(registry, queue, report, egress=EGRESS, sleep=clock.sleep)
    src = feed()
    await sup.reconcile([src])
    await settle(lambda: queue.qsize() >= 1)
    assert [t.identifier for t in queue.get_nowait()] == ["8851aa"]
    await sup.reconcile([])  # disabled
    polls = len(provider.requests)
    await clock.sleep(3600)
    for _ in range(50):
        await asyncio.sleep(0)
    assert len(provider.requests) == polls and sup.running == set()


async def test_auto_off_disables_the_source_once_after_n_minutes() -> None:
    clock = Clock()
    provider = Provider(clock, ok(OPENSKY))
    disabled: list[tuple[uuid.UUID, str, float]] = []

    async def disable(src: Source, reason: str) -> None:
        disabled.append((src.id, reason, clock()))

    src = feed(config={"auto_off_minutes": 2}, poll_interval_s=50)
    ctx = AdapterContext(src, TrackQueue(10), EGRESS, disable=disable)
    await adapter_class(OpenSkyAdapter, provider)().run(ctx)  # returns once switched off
    assert disabled == [(src.id, "auto_off", 1120.0)] and ctx.disabled
    assert provider.times == [1000.0, 1050.0, 1100.0]


async def test_a_new_run_keeps_the_auto_off_deadline_and_poll_schedule() -> None:
    """A worker restart or an admin edit makes a new Run (new context): the deadlines persist."""
    clock = Clock()
    provider = Provider(clock, ok(OPENSKY))
    store = MemoryDeadlines()  # Redis in the worker
    disabled: list[float] = []

    async def disable(src: Source, reason: str) -> None:
        disabled.append(clock())

    src = feed(config={"auto_off_minutes": 2}, poll_interval_s=50)
    await run_until(OpenSkyAdapter, src, provider, requests=1, deadlines=store)  # polled at 1000
    clock.t = 1010.0
    ctx = AdapterContext(src, TrackQueue(10), EGRESS, disable=disable, deadlines=store)
    await adapter_class(OpenSkyAdapter, provider)().run(ctx)
    assert disabled == [1120.0]  # not 1010 + 120
    assert provider.times == [1000.0, 1050.0, 1100.0]  # no early poll at 1010

    edited = feed(id=src.id, config={"auto_off_minutes": 1}, poll_interval_s=50)
    clock.t = 2000.0
    await adapter_class(OpenSkyAdapter, provider)().run(
        AdapterContext(edited, TrackQueue(10), EGRESS, disable=disable, deadlines=store)
    )
    assert disabled[-1] == 2060.0  # changed auto_off_minutes: fresh countdown


async def test_switched_off_run_is_dropped_so_re_enabling_starts_it_again() -> None:
    clock = Clock()
    provider = Provider(clock, ok(OPENSKY))
    store = MemoryDeadlines()

    async def disable(src: Source, reason: str) -> None:
        await store.clear(deadline_key(src.id, "off_at"))

    async def report(*_: Any) -> None:
        return None

    registry = {"opensky": adapter_class(OpenSkyAdapter, provider)}
    sup = Supervisor(
        registry, TrackQueue(10), report, egress=EGRESS, disable=disable, deadlines=store,
        sleep=clock.sleep,
    )  # fmt: skip
    src = feed(config={"auto_off_minutes": 1}, poll_interval_s=50)
    await sup.reconcile([src])
    await settle(lambda: sup.running == set(), steps=2000)
    polls = len(provider.times)
    await sup.reconcile([src])  # re-enabled before any reconcile saw it disabled: same snapshot
    await settle(lambda: len(provider.times) > polls, steps=2000)
    assert sup.running == {src.id}
    await sup.stop_all()
