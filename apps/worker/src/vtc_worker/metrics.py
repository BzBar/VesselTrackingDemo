"""Worker Prometheus metrics (SPEC §5.9, T-402), served on WORKER_METRICS_PORT by __main__.
Labels stay bounded: source alias + adapter kind (one pair per data_sources row), never track ids.
Dashboards and alert rules: infra/compose/observability/."""

from contextlib import suppress

from prometheus_client import Counter, Gauge, Histogram

SOURCE = ("source", "kind")
INGEST_TRACKS = Counter("vtc_ingest_tracks", "Tracks emitted to fusion", SOURCE)
LAST_OK = Gauge(
    "vtc_source_last_ok_timestamp_seconds",
    "Last healthy emit (or adapter start) per running source; gone when the source stops",
    SOURCE,
)
# The stopped alert waits max(300 s, 3 polls): poll_interval_s may be up to a day. 0 = streaming.
POLL_INTERVAL = Gauge("vtc_source_poll_interval_seconds", "Configured poll interval", SOURCE)
ADAPTER_RESTARTS = Counter(
    "vtc_adapter_restarts", "Adapter crashes (restarted with backoff)", SOURCE
)
QUEUE_DROPPED = Counter("vtc_queue_dropped_batches", "Oldest batches dropped to make room")
QUEUE_REJECTED = Counter("vtc_queue_rejected_batches", "Batches over the whole queue cap")
FUSION_LAG = Histogram("vtc_fusion_lag_seconds", "Batch enqueue to Redis write")
GEOFENCE_EVAL = Histogram("vtc_geofence_eval_seconds", "One geofence evaluation of all live tracks")


def forget(alias: str, kind: str) -> None:
    """Stopped or disabled source: drop its last-ok series so the stopped alert ignores it."""
    for gauge in (LAST_OK, POLL_INTERVAL):
        with suppress(KeyError):
            gauge.remove(alias, kind)
