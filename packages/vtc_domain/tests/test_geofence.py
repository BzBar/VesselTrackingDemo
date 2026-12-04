"""Replays packages/fixtures/geofence_scenarios.json (generated from geofenceEngine.ts with
simSpeedMultiplier=1). Alerts (minus random id) and presence state must match exactly."""

import re
from typing import Any

import pytest
from conftest import load
from vtc_domain.geofence import ZonePresenceState, asset_matches_rule, evaluate_geofences
from vtc_domain.models import GeofenceZone, TrackAsset

DATA: dict[str, Any] = load("geofence_scenarios.json")


@pytest.mark.parametrize("scenario", DATA["scenarios"], ids=lambda s: s["name"])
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
