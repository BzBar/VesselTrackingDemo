"""Fusion merge rules (no I/O): key normalisation, tier/priority, hold-down, ordering, skew."""

from datetime import UTC, datetime
from typing import Any

import pytest
from vtc_domain.models import NormalizedTrack
from vtc_worker.fusion import TrackMerger, track_key

T0 = 1_800_000_000.0  # report epoch seconds
OWN, COMMERCIAL, FREE, SIM = (3, 0), (2, 0), (1, 0), (0, 0)


def report(
    at: float, source: str = "a", identifier: str = "567000001", **kw: Any
) -> NormalizedTrack:
    return NormalizedTrack(
        source_id=source, domain="vessel", identifier=identifier,
        ts=datetime.fromtimestamp(at, UTC), **({"lat": 10, "lon": 100} | kw),
    )  # fmt: skip


@pytest.mark.parametrize(
    ("domain", "identifier", "key"),
    [
        ("vessel", " 567000001 ", "vessel:567000001"),
        ("helicopter", "8851AA", "helicopter:8851aa"),
        ("helicopter", "~2a01b", "helicopter:~2a01b"),  # adsb.lol non-ICAO (TIS-B) address
        ("vessel", "", None),
        ("vessel", "a b", None),
        ("vessel", "x:*", None),  # never a Redis key pattern or a second key part
        ("vessel", "9" * 65, None),
    ],
)
def test_key_is_domain_and_normalised_identifier(
    domain: str, identifier: str, key: str | None
) -> None:
    assert track_key(domain, identifier) == key


def test_same_asset_with_different_case_merges_into_one_key() -> None:
    m = TrackMerger(hold_down_s=60)
    assert m.merge(report(T0, identifier="8851aa"), FREE, T0) == "vessel:8851aa"
    assert m.merge(report(T0 + 1, identifier=" 8851AA"), FREE, T0 + 1) == "vessel:8851aa"
    assert list(m.latest) == ["vessel:8851aa"]


def test_lower_tier_is_dropped_while_the_higher_one_is_fresh_and_wins_after_hold_down() -> None:
    m = TrackMerger(hold_down_s=60)
    assert m.merge(report(T0, "own"), OWN, T0)
    assert m.merge(report(T0 + 5, "sim"), SIM, T0 + 5) is None
    assert m.merge(report(T0 + 59, "osky"), FREE, T0 + 59) is None
    assert m.counts["dropped_priority"] == 2
    assert m.merge(report(T0 + 61, "osky"), FREE, T0 + 61)  # own silent for 61 s
    assert m.merge(report(T0 + 62, "own"), OWN, T0 + 62)  # higher tier takes it back at once


def test_tier_beats_priority_and_priority_ranks_within_a_tier() -> None:
    m = TrackMerger(hold_down_s=60)
    assert m.merge(report(T0, "commercial"), (2, 0), T0)
    assert m.merge(report(T0 + 1, "osky"), (1, 99), T0 + 1) is None  # admin priority 99, free
    assert m.merge(report(T0 + 2, "commercial-b"), (2, 5), T0 + 2)
    assert m.merge(report(T0 + 3, "commercial"), (2, 0), T0 + 3) is None


def test_out_of_order_and_duplicate_reports_are_dropped_from_any_source() -> None:
    m = TrackMerger(hold_down_s=60)
    assert m.merge(report(T0 + 10, "a"), FREE, T0 + 10)
    assert m.merge(report(T0 + 10, "a"), FREE, T0 + 11) is None  # duplicate
    assert m.merge(report(T0 + 9, "b"), FREE, T0 + 11) is None  # same rank, older
    assert m.counts["dropped_out_of_order"] == 2
    # A higher rank may reclaim with a slightly older clock (source skew), not much older.
    assert m.merge(report(T0 + 9, "own"), OWN, T0 + 11)
    assert m.merge(report(T0 + 1, "own2"), (3, 9), T0 + 11) is None


def test_future_reports_beyond_the_skew_bound_are_rejected() -> None:
    m = TrackMerger(hold_down_s=60)
    assert m.merge(report(T0 + 29), FREE, T0)
    assert m.merge(report(T0 + 300, identifier="567000002"), FREE, T0) is None
    assert m.counts["dropped_future"] == 1 and m.counts["accepted"] == 1


def test_sanitises_values_the_assets_table_would_refuse() -> None:
    m = TrackMerger(hold_down_s=60)
    key = m.merge(report(T0, heading_deg=360.0, speed_kts=-1.0, altitude_ft=float("nan")), SIM, T0)
    assert key is not None
    t = m.accepted[key]
    assert (t.heading_deg, t.speed_kts, t.altitude_ft) == (0.0, None, None)


@pytest.mark.parametrize(("lat", "lon"), [(89.0, 100.0), (-85.06, 100.0)])
def test_positions_outside_the_redis_geo_range_are_dropped(lat: float, lon: float) -> None:
    m = TrackMerger(hold_down_s=60)
    assert m.merge(report(T0, lat=lat, lon=lon), SIM, T0) is None
    assert m.counts["dropped_invalid"] == 1 and m.latest == {}


def test_control_characters_are_stripped_from_text_fields() -> None:
    m = TrackMerger(hold_down_s=60)
    key = m.merge(report(T0, callsign="AB\x00C\n", name="\x1fX", destination="\x00"), SIM, T0)
    assert key is not None
    t = m.accepted[key]
    assert (t.callsign, t.name, t.destination) == ("ABC", "X", None)


def test_lone_surrogates_are_stripped_from_text_fields() -> None:
    m = TrackMerger(hold_down_s=60)
    key = m.merge(report(T0, callsign="HS\ud800X", nav_status="\udfff"), SIM, T0)
    assert key is not None
    t = m.accepted[key]
    assert (t.callsign, t.nav_status) == ("HSX", None)


class FailingDb:
    calls = 0

    def __call__(self) -> "FailingDb":
        return self

    async def __aenter__(self) -> "FailingDb":
        type(self).calls += 1
        raise RuntimeError("db down")

    async def __aexit__(self, *exc: object) -> None:
        return None


async def test_failed_snapshot_retries_its_rows_a_bounded_number_of_times() -> None:
    from redis.asyncio import Redis
    from vtc_worker.fusion import SNAPSHOT_MAX_RETRIES, LiveStore

    redis = Redis.from_url("redis://127.0.0.1:1/0")  # never connected
    store = LiveStore(redis, FailingDb(), 30, 180, 900)  # type: ignore[arg-type]
    store.dirty = {"vessel:1": report(T0)}
    for _ in range(SNAPSHOT_MAX_RETRIES):
        assert "vessel:1" in store.dirty
        with pytest.raises(RuntimeError):
            await store.snapshot()
    assert store.dirty == {}  # a poisoned row cannot block every later snapshot
    store.dirty = {"vessel:2": report(T0 + 1)}  # a newer report gets its own attempts
    with pytest.raises(RuntimeError):
        await store.snapshot()
    assert "vessel:2" in store.dirty
    await redis.aclose()


def test_sweep_marks_stale_once_then_removes_expired() -> None:
    m = TrackMerger(hold_down_s=60)
    m.merge(report(T0), FREE, T0)
    assert m.sweep(T0 + 100, stale_after=180, expire_after=900) == ([], [])
    assert m.sweep(T0 + 200, stale_after=180, expire_after=900) == (["vessel:567000001"], [])
    assert m.sweep(T0 + 300, stale_after=180, expire_after=900) == ([], [])
    assert m.sweep(T0 + 900, stale_after=180, expire_after=900) == ([], ["vessel:567000001"])
    assert m.latest == {}
