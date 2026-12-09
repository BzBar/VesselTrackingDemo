"""Base station health (DL-11): normaliser, status rules and time modes."""

from datetime import UTC, datetime
from typing import Any

from vtc_domain.base_stations import normalize_base_stations

NOW = datetime(2026, 12, 9, 22, 6, tzinfo=UTC)
OK = {"LocationId": "55", "Location": "MAWC", "LastUpdate": "2026-12-09T22:05:59-06:00",
      "AgeMins": -1, "IsBad": False, "Active": True}  # fmt: skip
LATE = {"LocationId": "54", "Location": "MGWJ", "LastUpdate": "2026-12-09T17:29:24-06:00",
        "AgeMins": -277, "IsBad": False, "Active": True}  # fmt: skip
OFF = {"LocationId": "58", "Location": "HL106", "LastUpdate": "2025-09-16T00:04:30-05:00",
       "AgeMins": -647882, "IsBad": False, "Active": False}  # fmt: skip


def norm(*rows: Any, mode: str = "wallclock_utc") -> Any:
    return normalize_base_stations(list(rows), time_mode=mode, now=NOW)


def test_the_sample_maps_green_yellow_and_hides_inactive() -> None:
    stations, dropped = norm(OK, LATE, OFF)
    assert dropped == 0
    assert [(s["name"], s["status"], s["ageMins"]) for s in stations] == [
        ("MAWC", "green", 1), ("MGWJ", "yellow", 277),
    ]  # fmt: skip
    assert stations[0]["lastUpdate"] == "2026-12-09T22:05:59+00:00"  # offset ignored


def test_age_15_is_green_16_is_yellow_and_bad_is_red_even_when_fresh() -> None:
    rows = [OK | {"LocationId": str(i), "AgeMins": a} for i, a in ((1, -15), (2, 16))]
    stations, _ = norm(*rows, OK | {"LocationId": "3", "IsBad": True})
    assert [s["status"] for s in stations] == ["green", "yellow", "red"]


def test_a_missing_age_falls_back_to_now_minus_last_update_by_time_mode() -> None:
    row = {k: v for k, v in OK.items() if k != "AgeMins"}
    assert norm(row)[0][0]["ageMins"] == 0  # 22:05:59 read as UTC, now 22:06
    assert norm(row, mode="as_is")[0][0]["ageMins"] == 0  # 04:05:59Z next day: future, clamped
    assert norm(row, mode="wallclock_tz:Asia/Bangkok")[0][0]["ageMins"] == 420


def test_bad_rows_are_dropped_and_counted() -> None:
    rows = [OK | {"Location": ""}, OK | {"LastUpdate": "nope"}, OK | {"Active": "yes"}, "x",
            OK | {"LocationId": 9, "Location": "x" * 200}]  # fmt: skip
    stations, dropped = norm(*rows)
    assert (stations, dropped) == ([], 5)


def test_a_non_array_is_none() -> None:
    assert normalize_base_stations({"a": 1}, time_mode="wallclock_utc", now=NOW) is None


def test_non_finite_or_huge_age_falls_back_or_is_capped_instead_of_crashing() -> None:
    import json

    rows = json.loads(
        '[{"LocationId": "1", "Location": "A", "LastUpdate": "2026-12-09T22:05:59-06:00",'
        ' "AgeMins": 1e999, "IsBad": false, "Active": true},'
        ' {"LocationId": "2", "Location": "B", "LastUpdate": "2026-12-09T22:05:59-06:00",'
        ' "AgeMins": NaN, "IsBad": false, "Active": true},'
        ' {"LocationId": "3", "Location": "C", "LastUpdate": "2026-12-09T22:05:59-06:00",'
        ' "AgeMins": -1e300, "IsBad": false, "Active": true}]'
    )
    stations, dropped = norm(*rows)
    assert dropped == 0
    assert [s["ageMins"] for s in stations] == [0, 0, 10**7]
