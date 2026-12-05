"""Prometheus metrics the observability dashboards and alerts read (T-402). No Docker."""

import asyncio

from prometheus_client import REGISTRY
from test_supervisor import Crasher, Harness, Streamer, settle, source, track
from vtc_worker.adapters import AdapterContext, TrackQueue


def value(name: str, **labels: str) -> float:
    return REGISTRY.get_sample_value(name, labels) or 0.0


async def test_emit_counts_tracks_per_source_and_stamps_last_ok() -> None:
    src = source("simulator", alias="sim-metrics")
    labels = {"source": "sim-metrics", "kind": "simulator"}
    before = value("vtc_ingest_tracks_total", **labels)
    ctx = AdapterContext(src, TrackQueue(10))
    ctx.emit([track("1"), track("2")])
    ctx.emit([])  # healthy, no tracks
    assert value("vtc_ingest_tracks_total", **labels) - before == 2
    assert ctx.last_ok_at is not None
    stamped = value("vtc_source_last_ok_timestamp_seconds", **labels)
    assert abs(stamped - ctx.last_ok_at.timestamp()) < 1


def test_queue_counts_dropped_and_rejected_batches() -> None:
    dropped, rejected = (
        value("vtc_queue_dropped_batches_total"),
        value("vtc_queue_rejected_batches_total"),
    )
    q = TrackQueue(2)
    q.offer([track("1"), track("2")])
    q.offer([track("3")])  # drops the first batch
    q.offer([track("4"), track("5"), track("6")])  # over the whole cap
    assert value("vtc_queue_dropped_batches_total") - dropped == 1
    assert value("vtc_queue_rejected_batches_total") - rejected == 1


async def test_supervisor_counts_restarts_and_forgets_stopped_sources() -> None:
    h = Harness({"simulator": Streamer, "opensky": Crasher})
    good = source("simulator", alias="good-m")
    bad = source("opensky", alias="bad-m", poll_interval_s=600)
    restarts = {"source": "bad-m", "kind": "opensky"}
    before = value("vtc_adapter_restarts_total", **restarts)
    await h.sup.reconcile([good, bad])
    await settle(lambda: len(h.sleeps) >= 2)
    assert value("vtc_adapter_restarts_total", **restarts) - before >= 2
    # Start is the baseline: a source that never delivers still ages into the stopped alert.
    assert value("vtc_source_last_ok_timestamp_seconds", **restarts) > 0
    assert value("vtc_source_poll_interval_seconds", **restarts) == 600
    await h.sup.stop_all()
    await asyncio.sleep(0)
    for labels in (restarts, {"source": "good-m", "kind": "simulator"}):
        for name in ("vtc_source_last_ok_timestamp_seconds", "vtc_source_poll_interval_seconds"):
            assert REGISTRY.get_sample_value(name, labels) is None
