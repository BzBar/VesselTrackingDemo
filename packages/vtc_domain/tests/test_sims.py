"""SIMS vessel JSON (DL-05): normaliser and RECORD_TIME modes."""

from datetime import UTC, datetime
from typing import Any

import pytest
from vtc_domain.sims import normalize_sims, parse_record_time, valid_time_mode

ROW: dict[str, Any] = {
    "VESSEL_NAME": "SINGH DEIY 2", "SIMS_VESSEL_TYPE": 74, "AIS_ID": 242424242,
    "RECORD_TIME": "2026-12-09T18:49:28-06:00", "LATITUDE": 12.569992, "LONGITUDE": 100.909582,
    "SOG": 6.5, "COG": 241.9, "HEADING": 0, "ORIENT": 242, "isOldData": False,
}  # fmt: skip


def norm(*rows: dict[str, Any], mode: str = "wallclock_utc") -> Any:
    return normalize_sims(list(rows), source_id="s1", time_mode=mode)


def test_the_sample_row_maps_with_wallclock_read_as_utc() -> None:
    (t,), dropped = norm(ROW)
    assert dropped == 0
    assert (t.domain, t.identifier, t.name, t.vessel_type) == (
        "vessel",
        "242424242",
        "SINGH DEIY 2",
        74,
    )
    assert (t.lat, t.lon, t.speed_kts, t.heading_deg) == (12.569992, 100.909582, 6.5, 242.0)
    assert t.ts == datetime(2026, 12, 9, 18, 49, 28, tzinfo=UTC)  # offset ignored
    assert t.ts.astimezone(UTC).isoformat() == "2026-12-09T18:49:28+00:00"


@pytest.mark.parametrize(
    ("mode", "expected"),
    [
        ("wallclock_utc", "2026-12-09T18:49:28+00:00"),
        ("as_is", "2026-12-10T00:49:28+00:00"),
        ("wallclock_tz:Asia/Bangkok", "2026-12-09T11:49:28+00:00"),
    ],
)
def test_time_modes(mode: str, expected: str) -> None:
    parsed = parse_record_time("2026-12-09T18:49:28-06:00", mode)
    assert parsed is not None and parsed.isoformat() == expected


def test_naive_and_z_times() -> None:
    assert parse_record_time("2026-12-09T18:49:28", "as_is") == datetime(
        2026, 12, 9, 18, 49, 28, tzinfo=UTC
    )
    assert parse_record_time("2026-12-09T18:49:28Z", "wallclock_utc") == datetime(
        2026, 12, 9, 18, 49, 28, tzinfo=UTC
    )
    assert parse_record_time("garbage", "as_is") is None
    assert parse_record_time(12345, "as_is") is None


def test_valid_time_mode() -> None:
    assert all(valid_time_mode(m) for m in ("wallclock_utc", "as_is", "wallclock_tz:Asia/Bangkok"))
    assert not any(
        valid_time_mode(m) for m in ("", "utc", "wallclock_tz:", "wallclock_tz:Nope/Zone")
    )


def test_unknown_name_and_zero_type_and_heading_fallbacks() -> None:
    (t,), _ = norm(ROW | {"VESSEL_NAME": " unknown ", "SIMS_VESSEL_TYPE": 0, "ORIENT": None})
    assert (t.name, t.vessel_type, t.heading_deg) == (None, None, 241.9)  # HEADING 0 unknown -> COG
    (t,), _ = norm(ROW | {"ORIENT": None, "HEADING": 90})
    assert t.heading_deg == 90
    (t,), _ = norm(ROW | {"SIMS_VESSEL_TYPE": 100})
    assert t.vessel_type is None


def test_invalid_rows_are_dropped_and_counted() -> None:
    rows: list[Any] = [
        ROW | {"LATITUDE": 95}, ROW | {"LONGITUDE": None}, ROW | {"LATITUDE": "x"},
        ROW | {"AIS_ID": None}, ROW | {"AIS_ID": 123}, ROW | {"RECORD_TIME": "nope"}, "junk",
        ROW | {"AIS_ID": 242424243},
    ]  # fmt: skip
    tracks, dropped = norm(*rows)
    assert [t.identifier for t in tracks] == ["242424243"] and dropped == 7


def test_old_data_is_a_flag_and_the_time_stays_real() -> None:
    (old,), _ = norm(ROW | {"isOldData": True})
    (live,), _ = norm(ROW)
    assert old.old_data is True and live.old_data is False
    assert old.ts == live.ts


def test_not_a_list_is_malformed() -> None:
    assert normalize_sims({"a": 1}, source_id="s", time_mode="as_is") is None
