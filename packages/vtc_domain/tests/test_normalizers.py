"""packages/fixtures/normalizers.json is hand-written from legacy/server.ts /api/feeds/test (the TS
normalizers are inline in the route, so they cannot be imported to generate it)."""

from datetime import UTC, datetime
from typing import Any

import pytest
from conftest import load
from vtc_domain.normalizers import normalize_adsb_v2, normalize_generic_json, normalize_opensky

TS = datetime(2026, 1, 1, tzinfo=UTC)


@pytest.mark.parametrize("c", load("normalizers.json"), ids=lambda c: c["name"])
def test_normalizer(c: dict[str, Any]) -> None:
    payload = c["payload"]
    if c["kind"] == "opensky":
        out = normalize_opensky(payload, source_id="src-1", ts=TS)
    elif c["kind"] == "adsb_v2":
        out = normalize_adsb_v2(payload, source_id="src-1", ts=TS)
    else:
        out = normalize_generic_json(payload, source_id="src-1", ts=TS, domain=c["domain"])
    assert all(t.source_id == "src-1" and t.ts == TS for t in out)
    got = [t.model_dump(exclude={"source_id", "ts"}, exclude_defaults=True) for t in out]
    assert got == c["expected"]


def test_track_count_is_capped_at_40() -> None:
    states = [[f"a{i}", "X", "T", 1, 1, 100.0, 10.0] for i in range(45)]
    ac = [{"hex": f"a{i}", "lat": 10.0, "lon": 100.0} for i in range(45)]
    items = [{"id": f"a{i}", "lat": 10.0, "lon": 100.0} for i in range(45)]
    assert len(normalize_opensky({"states": states}, source_id="s", ts=TS)) == 40
    assert len(normalize_adsb_v2({"ac": ac}, source_id="s", ts=TS)) == 40
    assert len(normalize_generic_json(items, source_id="s", ts=TS, domain="vessel")) == 40
    # live adapters (worker) pass their own cap
    assert len(normalize_opensky({"states": states}, source_id="s", ts=TS, limit=44)) == 44
    assert len(normalize_adsb_v2({"ac": ac}, source_id="s", ts=TS, limit=44)) == 44


def test_non_object_rows_are_skipped() -> None:
    # TS throws on these rows (whole request fails); Python skips the bad row.
    assert normalize_opensky({"states": [None, 5]}, source_id="s", ts=TS) == []
    assert normalize_adsb_v2({"ac": [None, "x"]}, source_id="s", ts=TS) == []
    assert normalize_generic_json([None, 1], source_id="s", ts=TS, domain="vessel") == []
