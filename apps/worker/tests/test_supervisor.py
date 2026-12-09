"""Supervisor with fake adapters: isolation, backoff, reconcile, queue, health (no Docker)."""

import asyncio
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from structlog.testing import capture_logs
from vtc_domain.models import NormalizedTrack
from vtc_worker.adapters import AdapterContext, Source, TrackAdapter, TrackQueue
from vtc_worker.supervisor import Supervisor


def source(kind: str = "simulator", **kw: Any) -> Source:
    fields: dict[str, Any] = {
        "id": uuid.uuid4(), "alias": f"src-{kind}", "adapter_kind": kind, "domain": "vessel",
        "endpoint_url": None, "config": {}, "poll_interval_s": None, "priority": 0,
    } | kw  # fmt: skip
    return Source(**fields)


def track(identifier: str = "567000001") -> NormalizedTrack:
    now = datetime.now(UTC)
    return NormalizedTrack(
        source_id="s", domain="vessel", identifier=identifier, ts=now, lat=10, lon=100
    )


class Streamer:
    """Emits one batch, then idles until cancelled."""

    kind = "simulator"
    started = 0
    cancelled = 0

    async def run(self, ctx: AdapterContext) -> None:
        type(self).started += 1
        ctx.emit([track()])
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            type(self).cancelled += 1
            raise


class Crasher:
    kind = "opensky"

    async def run(self, ctx: AdapterContext) -> None:
        raise RuntimeError("GET https://bob:hunter2@feed.test/v1?apikey=s3cr3t failed")


Status = tuple[uuid.UUID, str, datetime | None, str | None]


class Harness:
    def __init__(self, registry: dict[str, type[TrackAdapter]], queue_size: int = 10) -> None:
        Streamer.started = Streamer.cancelled = 0
        self.queue = TrackQueue(queue_size)
        self.statuses: list[Status] = []
        self.sleeps: list[float] = []
        self.sup = Supervisor(
            registry, self.queue, self.report, sleep=self.fake_sleep, jitter=lambda: 1.0
        )

    async def report(
        self, sid: uuid.UUID, state: str, ok: datetime | None, err: str | None
    ) -> None:
        self.statuses.append((sid, state, ok, err))

    async def fake_sleep(self, delay: float) -> None:
        self.sleeps.append(delay)
        await asyncio.sleep(0)


async def settle(until: Any, steps: int = 200) -> None:
    for _ in range(steps):
        if until():
            return
        await asyncio.sleep(0)
    raise AssertionError("condition not reached")


async def test_crashing_adapter_does_not_affect_others() -> None:
    h = Harness({"simulator": Streamer, "opensky": Crasher})
    good, bad = source("simulator"), source("opensky")
    await h.sup.reconcile([good, bad])
    await settle(lambda: len(h.sleeps) >= 3)
    assert h.sup.running == {good.id, bad.id}  # crasher keeps being restarted, not dropped
    assert Streamer.started == 1 and Streamer.cancelled == 0
    assert h.queue.qsize() == 1
    await h.sup.stop_all()
    assert h.sup.running == set()
    assert Streamer.cancelled == 1


async def test_backoff_doubles_with_jitter_up_to_cap_and_resets_after_data() -> None:
    class FlakyThenData:
        kind = "simulator"
        runs = 0

        async def run(self, ctx: AdapterContext) -> None:
            type(self).runs += 1
            if type(self).runs == 4:
                ctx.emit([track()])
            raise ConnectionError("down")

    h = Harness({"simulator": FlakyThenData})
    jitters = iter([1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0] + [1.0] * 50)
    h.sup = Supervisor(
        {"simulator": FlakyThenData}, h.queue, h.report, sleep=h.fake_sleep,
        jitter=lambda: next(jitters), backoff_base_s=1, backoff_cap_s=4,
    )  # fmt: skip
    await h.sup.reconcile([source()])
    await settle(lambda: len(h.sleeps) >= 7)
    await h.sup.stop_all()
    # jitter scales the delay to 50..100 %; run 4 delivered data, so the backoff restarts at 1 s.
    assert h.sleeps[:7] == [1, 1, 4, 1, 2, 4, 4]


async def test_health_reports_errors_without_credentials_or_query() -> None:
    h = Harness({"opensky": Crasher})
    s = source("opensky")
    await h.sup.reconcile([s])
    await settle(lambda: h.statuses)
    await h.sup.stop_all()
    sid, state, _, err = h.statuses[0]
    assert (sid, state) == (s.id, "error")
    assert err == "RuntimeError: GET https://feed.test failed"
    assert h.statuses[-1][:2] == (s.id, "stopped")


async def test_reconcile_starts_stops_and_restarts_changed_sources() -> None:
    h = Harness({"simulator": Streamer})
    a, b = source(), source()
    await h.sup.reconcile([a, b])
    await settle(lambda: Streamer.started == 2)
    await h.sup.reconcile([a, b])  # unchanged: nothing restarts
    assert (Streamer.started, Streamer.cancelled) == (2, 0)
    moved = Source(**{**a.__dict__, "config": {"interval": 5}})
    await h.sup.reconcile([moved])  # a changed, b disabled
    await settle(lambda: Streamer.started == 3)
    assert h.sup.running == {a.id}
    assert Streamer.cancelled == 2
    await h.sup.stop_all()


async def test_reconcile_reports_last_ok_once_and_ignores_unknown_kinds() -> None:
    h = Harness({"simulator": Streamer})
    s, unknown = source(), source("adsb_sbs")
    await h.sup.reconcile([s, unknown])
    await settle(lambda: Streamer.started == 1)
    await h.sup.reconcile([s, unknown])
    await h.sup.reconcile([s, unknown])
    assert [st[:2] for st in h.statuses] == [(s.id, "ok")]
    assert h.statuses[0][2] is not None
    assert h.sup.running == {s.id}
    await h.sup.stop_all()


async def test_status_sink_failure_does_not_stop_supervision() -> None:
    h = Harness({"opensky": Crasher})

    async def broken(*_: Any) -> None:
        raise OSError("redis down")

    h.sup = Supervisor({"opensky": Crasher}, h.queue, broken, sleep=h.fake_sleep)
    await h.sup.reconcile([source("opensky")])
    await settle(lambda: len(h.sleeps) >= 3)
    await h.sup.stop_all()


async def test_returning_adapter_is_restarted_as_a_failure() -> None:
    class Quitter:
        kind = "simulator"

        async def run(self, ctx: AdapterContext) -> None:
            return None

    h = Harness({"simulator": Quitter})
    await h.sup.reconcile([source()])
    await settle(lambda: len(h.statuses) >= 2)
    await h.sup.stop_all()
    assert h.statuses[0][3] == "adapter returned unexpectedly"


def test_full_queue_drops_the_oldest_batches_until_the_tracks_fit() -> None:
    q = TrackQueue(4)
    for idents in (["1", "2"], ["3"], ["4"], ["5", "6"]):
        assert q.offer([track(i) for i in idents])
    assert q.tracks == 4 and q.dropped == 1  # ["1", "2"] dropped as a whole batch
    assert [t.identifier for t in q.get_nowait()] == ["3"]
    assert q.tracks == 3


def test_batch_larger_than_the_whole_cap_is_rejected_and_keeps_the_queue() -> None:
    q = TrackQueue(2)
    q.offer([track("1")])
    assert not q.offer([track(str(i)) for i in range(3)])
    assert q.rejected == 1 and q.qsize() == 1 and q.tracks == 1


def test_emit_logs_a_rejected_batch() -> None:
    ctx = AdapterContext(source(), TrackQueue(1))
    with capture_logs() as logs:
        ctx.emit([track("1"), track("2")])
    assert logs[0]["event"] == "batch_rejected" and logs[0]["tracks"] == 2
    assert ctx.last_ok_at is not None


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (ValueError("plain"), "ValueError: plain"),
        (OSError("tcp://u:p@10.0.0.5:10110 refused"), "OSError: tcp://10.0.0.5:10110 refused"),
        (ValueError("x" * 500), "ValueError: " + "x" * 288),
        # raw `@` inside the password: everything up to the last `@` is userinfo
        (OSError("https://u:p@ss@feed.test/x refused"), "OSError: https://feed.test refused"),
        (
            ValueError("header Authorization: Bearer abc.def"),
            "ValueError: header Authorization: [redacted]",
        ),
        (ValueError("got bearer abc123 back"), "ValueError: got bearer [redacted] back"),
        (ValueError("Basic dXNlcjpwdw== rejected"), "ValueError: Basic [redacted] rejected"),
        (
            ValueError("GET /v1?apikey=s3 &Token=t1"),
            "ValueError: GET /v1?apikey=[redacted] &Token=[redacted]",
        ),
        (
            ValueError("query x=1&access_token=t2&y=2"),
            "ValueError: query x=1&access_token=[redacted]&y=2",
        ),
        (
            ValueError('{"password": "hunter2", "a": 1}'),
            'ValueError: {"password": [redacted], "a": 1}',
        ),
        (
            ValueError("secret=s passwd:p api-key = k API_KEY=K key: v"),
            "ValueError: secret=[redacted] passwd:[redacted] api-key = [redacted] "
            "API_KEY=[redacted] key: [redacted]",
        ),
        # headers: everything after `Authorization:` / `Cookie:` up to the end of the line
        (
            ValueError("headers {'Authorization': 'Token abcdef', 'X': 1}"),
            "ValueError: headers {'Authorization': [redacted]",
        ),
        (ValueError("Cookie: session=abc; theme=dark"), "ValueError: Cookie: [redacted]"),
        (ValueError("Set-Cookie: sid=abc"), "ValueError: Set-Cookie: [redacted]"),
        # quoted values with spaces, URL-encoded separators
        (ValueError('{"password":"hun ter2"}'), 'ValueError: {"password":[redacted]}'),
        (ValueError("q=apikey%3Dxyz"), "ValueError: q=apikey=[redacted]"),
        (ValueError("session='a b' next"), "ValueError: session=[redacted] next"),
        (
            ValueError(
                "Traceback (most recent call last):\n"
                "  headers={'authorization': 'Token t0k'}\n"
                "  body={'secret': 's1 s2', 'n': 1}\n"
                "Cookie: a=b"
            ),
            "ValueError: Traceback (most recent call last):\n"
            "  headers={'authorization': [redacted]\n"
            "  body={'secret': [redacted], 'n': 1}\n"
            "Cookie: [redacted]",
        ),
    ],
)
def test_safe_error(exc: Exception, expected: str) -> None:
    from vtc_worker.supervisor import safe_error

    assert safe_error(exc) == expected
