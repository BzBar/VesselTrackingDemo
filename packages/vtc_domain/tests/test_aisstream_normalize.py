"""Recorded aisstream.io messages (shape from the aisstream.io documentation)."""

from typing import Any

from vtc_domain.aisstream import MAX_STATICS, normalize_aisstream

POSITION: dict[str, Any] = {
    "MessageType": "PositionReport",
    "MetaData": {
        "MMSI": 567123456, "ShipName": "SEA PEARL@@ ", "latitude": 13.1, "longitude": 100.9,
        "time_utc": "2026-12-09 10:00:00.123456789 +0000 UTC",
    },
    "Message": {"PositionReport": {
        "UserID": 567123456, "Sog": 12.3, "Cog": 87.0, "TrueHeading": 85, "Latitude": 13.1,
        "Longitude": 100.9, "NavigationalStatus": 0, "MessageID": 1,
    }},
}  # fmt: skip
STATIC: dict[str, Any] = {
    "MessageType": "ShipStaticData",
    "MetaData": {"MMSI": 567123456, "ShipName": "SEA PEARL"},
    "Message": {"ShipStaticData": {
        "UserID": 567123456, "Name": "SEA PEARL@@@", "Type": 70, "Destination": "LAEM CHABANG@@",
        "CallSign": "HSAB@@@", "Dimension": {"A": 100, "B": 20, "C": 10, "D": 10},
    }},
}  # fmt: skip


def norm(msg: object, statics: dict[str, dict[str, Any]] | None = None) -> Any:
    return normalize_aisstream(msg, source_id="s1", statics={} if statics is None else statics)


def test_position_report() -> None:
    t = norm(POSITION)
    assert (t.domain, t.identifier, t.lat, t.lon) == ("vessel", "567123456", 13.1, 100.9)
    assert (t.speed_kts, t.heading_deg, t.nav_status) == (12.3, 85.0, "Under way using engine")
    assert (t.name, t.vessel_type) == ("SEA PEARL", None)


def test_static_data_is_kept_for_later_positions() -> None:
    statics: dict[str, dict[str, Any]] = {}
    assert norm(STATIC, statics) is None
    t = norm(POSITION, statics)
    assert (t.name, t.vessel_type, t.destination, t.callsign) == (
        "SEA PEARL",
        70,
        "LAEM CHABANG",
        "HSAB",
    )


def test_unknown_markers_become_none() -> None:
    pos = POSITION["Message"]["PositionReport"] | {"Sog": 102.3, "TrueHeading": 511, "Cog": 360}
    t = norm(POSITION | {"Message": {"PositionReport": pos}})
    assert (t.speed_kts, t.heading_deg) == (None, None)


def test_heading_falls_back_to_course() -> None:
    pos = POSITION["Message"]["PositionReport"] | {"TrueHeading": 511, "Cog": 140.5}
    assert norm(POSITION | {"Message": {"PositionReport": pos}}).heading_deg == 140.5


def test_class_b_position() -> None:
    pos = {"UserID": 567000001, "Sog": 3.0, "Cog": 10.0, "TrueHeading": 511,
           "Latitude": 7.9, "Longitude": 98.4}  # fmt: skip
    t = norm({"MessageType": "StandardClassBPositionReport", "MetaData": {"MMSI": 567000001},
              "Message": {"StandardClassBPositionReport": pos}})  # fmt: skip
    assert (t.identifier, t.heading_deg, t.nav_status) == ("567000001", 10.0, None)


def test_bad_messages_are_skipped() -> None:
    pos = POSITION["Message"]["PositionReport"]
    bad_messages: list[object] = [
        None, [], {}, {"error": "Api Key Is Not Valid"},
        POSITION | {"MetaData": {"MMSI": 12}, "Message": {"PositionReport": pos | {"UserID": 12}}},
        POSITION | {"Message": {"PositionReport": pos | {"Latitude": 91.0}}},
        POSITION | {"Message": {"PositionReport": pos | {"Longitude": 181.0}}},
        POSITION | {"Message": {"PositionReport": pos | {"Latitude": "x"}}},
        POSITION | {"MessageType": "AidsToNavigationReport"},
    ]  # fmt: skip
    for bad in bad_messages:
        assert norm(bad) is None


def test_statics_are_bounded() -> None:
    statics: dict[str, dict[str, Any]] = {}
    for i in range(MAX_STATICS + 5):
        ship = STATIC["Message"]["ShipStaticData"] | {"UserID": 100_000_000 + i}
        norm({"MessageType": "ShipStaticData", "MetaData": {"MMSI": 100_000_000 + i},
              "Message": {"ShipStaticData": ship}}, statics)  # fmt: skip
    assert len(statics) == MAX_STATICS and "100000000" not in statics


def test_texts_are_capped() -> None:
    ship = STATIC["Message"]["ShipStaticData"] | {"Name": "N" * 500, "Destination": "D" * 500}
    statics: dict[str, dict[str, Any]] = {}
    norm(STATIC | {"Message": {"ShipStaticData": ship}}, statics)
    t = norm(POSITION, statics)
    assert (len(t.name), len(t.destination)) == (64, 64)
