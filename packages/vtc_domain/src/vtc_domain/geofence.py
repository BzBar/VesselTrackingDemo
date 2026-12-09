"""Port of apps/web/src/utils/geofenceEngine.ts: same state machine, real time instead of sim speed.

The TS engine scaled loiter dwell by simSpeedMultiplier; here dwell is wall-clock time, which
equals the TS result with multiplier 1 (how packages/fixtures/geofence_scenarios.json is made).
"""

import secrets
from datetime import UTC, datetime, timedelta

from vtc_domain._js import js_number_str, js_to_fixed
from vtc_domain.models import CamelModel, GeofenceZone, SpatialAlertEvent, TrackAsset
from vtc_domain.spatial import is_point_inside_geometry

ALERT_COOLDOWN_MS = 18_000
DEFAULT_MAX_SPEED_KTS = 12.0
DEFAULT_MAX_LOITER_MINUTES = 5.0
_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


class ZonePresenceState(CamelModel):
    inside: bool
    entered_at_ms: int
    last_alert_at_ms: int


def asset_matches_rule(asset: TrackAsset, rule: GeofenceZone) -> bool:
    match rule.target_mode:
        case "all":
            return True
        case "by_type":  # target_values = vessel type rule ids; helicopters never match
            return asset.domain == "vessel" and asset.vessel_type_rule_id in rule.target_values
        case "by_group":  # target_values = fleet ids
            in_fleet = any(f in rule.target_values for f in asset.fleet_ids)
            return asset.domain == "vessel" and in_fleet
        case "by_asset_list":  # target_values = MMSIs
            return asset.id in rule.target_values or asset.identifier in rule.target_values
    return False


def evaluate_geofences(
    assets: list[TrackAsset],
    rules: list[GeofenceZone],
    presence: dict[str, ZonePresenceState],
    now_ms: int,
) -> list[SpatialAlertEvent]:
    """Evaluate every enabled rule against every matching asset at `now_ms` (Unix epoch ms).

    Mutates `presence` (key "{rule_id}::{asset_id}") and returns the new alerts.
    """
    new_alerts: list[SpatialAlertEvent] = []

    def state(inside: bool, entered_at_ms: int, last_alert_at_ms: int) -> ZonePresenceState:
        return ZonePresenceState(
            inside=inside, entered_at_ms=entered_at_ms, last_alert_at_ms=last_alert_at_ms
        )

    for rule in rules:
        if not rule.enabled:
            continue
        for asset in assets:
            if not asset_matches_rule(asset, rule):
                continue

            key = f"{rule.id}::{asset.id}"
            inside_now = is_point_inside_geometry(asset.lat, asset.lon, rule.geometry)
            prev = presence.get(key)

            def alert(reason: str, rule: GeofenceZone = rule, asset: TrackAsset = asset) -> None:
                new_alerts.append(_build_alert(rule, asset, reason, now_ms))

            if prev is None:
                presence[key] = state(inside_now, now_ms if inside_now else 0, 0)
                # Immediate alert if spawned inside an exclusion zone.
                if inside_now and rule.rule_type == "exclusion_breach":
                    presence[key] = state(True, now_ms, now_ms)
                    alert(
                        f"Entered restricted exclusion zone ({js_to_fixed(asset.speed_kts, 1)} kts)"
                    )
                continue

            cooldown_elapsed = now_ms - prev.last_alert_at_ms > ALERT_COOLDOWN_MS

            if rule.rule_type == "entry_exit":
                if not prev.inside and inside_now:
                    presence[key] = state(True, now_ms, now_ms)
                    alert(f"Entered zone ({asset.asset_type})")
                elif prev.inside and not inside_now:
                    presence[key] = state(False, 0, now_ms)
                    alert(f"Exited zone ({asset.asset_type})")

            elif rule.rule_type == "exclusion_breach":
                if not prev.inside and inside_now:
                    presence[key] = state(True, now_ms, now_ms)
                    alert(f"Exclusion zone breach at {js_to_fixed(asset.speed_kts, 1)} kts")
                elif prev.inside and not inside_now:
                    presence[key] = state(False, 0, prev.last_alert_at_ms)

            elif rule.rule_type == "speed_limit":
                limit = (
                    rule.max_speed_kts if rule.max_speed_kts is not None else DEFAULT_MAX_SPEED_KTS
                )
                if inside_now and asset.speed_kts > limit and (not prev.inside or cooldown_elapsed):
                    presence[key] = state(
                        True, prev.entered_at_ms if prev.inside else now_ms, now_ms
                    )
                    alert(
                        f"Speed {js_to_fixed(asset.speed_kts, 1)} kts exceeded "
                        f"{js_number_str(limit)} kt limit"
                    )
                else:
                    presence[key] = state(
                        inside_now,
                        (prev.entered_at_ms or now_ms) if inside_now else 0,
                        prev.last_alert_at_ms,
                    )

            elif inside_now:  # loiter_limit
                entered_at = (prev.entered_at_ms or now_ms) if prev.inside else now_ms
                dwell_minutes = (now_ms - entered_at) / 60_000
                max_min = (
                    rule.max_loiter_minutes
                    if rule.max_loiter_minutes is not None
                    else DEFAULT_MAX_LOITER_MINUTES
                )
                if dwell_minutes >= max_min and cooldown_elapsed:
                    presence[key] = state(True, entered_at, now_ms)
                    alert(f"Loitering inside zone ({js_to_fixed(dwell_minutes, 1)} min elapsed)")
                elif not prev.inside:
                    presence[key] = state(True, now_ms, prev.last_alert_at_ms)
            elif prev.inside:
                presence[key] = state(False, 0, prev.last_alert_at_ms)

    return new_alerts


def _build_alert(
    rule: GeofenceZone, asset: TrackAsset, reason: str, now_ms: int
) -> SpatialAlertEvent:
    ts = _EPOCH + timedelta(milliseconds=now_ms)
    return SpatialAlertEvent(
        id=f"alt-{now_ms}-{rule.id}-{asset.id}-{secrets.token_hex(2)}",
        rule_id=rule.id,
        rule_name=rule.name,
        rule_type=rule.rule_type,
        asset_id=asset.id,
        asset_name=asset.name,
        asset_callsign=asset.callsign,
        asset_domain=asset.domain,
        asset_type=asset.asset_type,
        fleet_group=asset.fleet_group,
        reason=reason,
        severity=rule.severity,
        timestamp=ts.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        lat=asset.lat,
        lon=asset.lon,
        acknowledged=False,
    )
