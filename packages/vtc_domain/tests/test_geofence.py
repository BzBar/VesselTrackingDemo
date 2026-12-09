"""Replays packages/fixtures/geofence_scenarios.json (generated from geofenceEngine.ts with
simSpeedMultiplier=1). Alerts (minus random id) and presence state must match exactly."""

import re
from typing import Any

import pytest
from conftest import load
from vtc_domain.geofence import ZonePresenceState, asset_matches_rule, evaluate_geofences
from vtc_domain.models import GeofenceZone, TrackAsset

DATA: dict[str, Any] = load("geofence_scenarios.json")


# The fixtures come from the TS engine, whose by_type / by_group match free-text asset fields; DL-14
# made them fleet / vessel type rule ids, tested below.
LEGACY = {"by_type", "by_group"}
SCENARIOS = [s for s in DATA["scenarios"] if not LEGACY & {r["targetMode"] for r in s["rules"]}]


@pytest.mark.parametrize("scenario", SCENARIOS, ids=lambda s: s["name"])
def test_scenario(scenario: dict[str, Any]) -> None:
    rules = [GeofenceZone.model_validate(r) for r in scenario["rules"]]
    presence: dict[str, ZonePresenceState] = {}
    for step in scenario["steps"]:
        assets = [
            TrackAsset.model_validate({**DATA["assets"][u["ref"]], **u}) for u in step["assets"]
        ]
        alerts = evaluate_geofences(assets, rules, presence, step["nowMs"])
        for a in alerts:
            assert re.fullmatch(rf"alt-{step['nowMs']}-{a.rule_id}-{a.asset_id}-\w{{4}}", a.id)
        assert [a.model_dump(by_alias=True, exclude={"id"}) for a in alerts] == step["alerts"]
        assert {k: v.model_dump(by_alias=True) for k, v in presence.items()} == step["presence"]


def test_unknown_target_mode_matches_nothing() -> None:
    rule = GeofenceZone.model_validate(DATA["scenarios"][0]["rules"][0])
    asset = TrackAsset.model_validate(DATA["assets"]["A"])
    assert asset_matches_rule(asset, rule)
    assert not asset_matches_rule(asset, rule.model_copy(update={"target_mode": "bogus"}))


def rule_for(mode: str, values: list[str]) -> GeofenceZone:
    base = DATA["scenarios"][0]["rules"][0]
    return GeofenceZone.model_validate({**base, "targetMode": mode, "targetValues": values})


def asset_with(**kw: object) -> TrackAsset:
    return TrackAsset.model_validate({**DATA["assets"]["A"], **kw})


def test_fleet_mode_matches_any_fleet_of_the_vessel() -> None:
    rule = rule_for("by_group", ["f2"])
    assert asset_matches_rule(asset_with(fleetIds=["f1", "f2"]), rule)
    assert not asset_matches_rule(asset_with(fleetIds=["f1"]), rule)
    assert not asset_matches_rule(asset_with(), rule)


def test_vessel_type_mode_matches_the_rule_of_the_ais_code() -> None:
    rule = rule_for("by_type", ["t1", "t2"])
    assert asset_matches_rule(asset_with(vesselTypeRuleId="t2"), rule)
    assert not asset_matches_rule(asset_with(vesselTypeRuleId="t9"), rule)
    assert not asset_matches_rule(asset_with(), rule)


def test_helicopters_never_match_fleet_or_vessel_type() -> None:
    heli = asset_with(domain="helicopter", fleetIds=["f1"], vesselTypeRuleId="t1")
    assert not asset_matches_rule(heli, rule_for("by_group", ["f1"]))
    assert not asset_matches_rule(heli, rule_for("by_type", ["t1"]))
