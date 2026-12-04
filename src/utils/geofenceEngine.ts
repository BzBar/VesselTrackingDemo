import type {
  GeofenceZone,
  SpatialAlertEvent,
  TrackAsset,
} from '../types/tracking.ts';
import {isPointInsideGeometry} from './spatialMath.ts';

export interface ZonePresenceState {
  inside: boolean;
  enteredAtMs: number;
  lastAlertAtMs: number;
}

export function assetMatchesRule(
  asset: TrackAsset,
  rule: GeofenceZone,
): boolean {
  switch (rule.targetMode) {
    case 'all':
      return true;
    case 'by_type':
      return rule.targetValues.includes(asset.assetType);
    case 'by_group':
      return rule.targetValues.includes(asset.fleetGroup);
    case 'by_asset_list':
      return (
        rule.targetValues.includes(asset.id) ||
        rule.targetValues.includes(asset.identifier)
      );
    default:
      return false;
  }
}

export function evaluateGeofences(
  assets: TrackAsset[],
  rules: GeofenceZone[],
  presenceMap: Map<string, ZonePresenceState>,
  nowMs: number,
  simSpeedMultiplier: number,
): SpatialAlertEvent[] {
  const newAlerts: SpatialAlertEvent[] = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;

    for (const asset of assets) {
      if (!assetMatchesRule(asset, rule)) continue;

      const key = `${rule.id}::${asset.id}`;
      const insideNow = isPointInsideGeometry(asset.lat, asset.lon, rule.geometry);
      const prev = presenceMap.get(key);

      if (!prev) {
        presenceMap.set(key, {
          inside: insideNow,
          enteredAtMs: insideNow ? nowMs : 0,
          lastAlertAtMs: 0,
        });
        // Immediate alert if spawned inside an exclusion zone or exceeding speed limit
        if (insideNow && rule.ruleType === 'exclusion_breach') {
          presenceMap.set(key, {
            inside: true,
            enteredAtMs: nowMs,
            lastAlertAtMs: nowMs,
          });
          newAlerts.push(
            buildAlert(
              rule,
              asset,
              `Entered restricted exclusion zone (${asset.speedKts.toFixed(1)} kts)`,
              nowMs,
            ),
          );
        }
        continue;
      }

      const cooldownElapsed = nowMs - prev.lastAlertAtMs > 18000;

      if (rule.ruleType === 'entry_exit') {
        if (!prev.inside && insideNow) {
          presenceMap.set(key, {
            inside: true,
            enteredAtMs: nowMs,
            lastAlertAtMs: nowMs,
          });
          newAlerts.push(
            buildAlert(rule, asset, `Entered zone (${asset.assetType})`, nowMs),
          );
        } else if (prev.inside && !insideNow) {
          presenceMap.set(key, {
            inside: false,
            enteredAtMs: 0,
            lastAlertAtMs: nowMs,
          });
          newAlerts.push(
            buildAlert(rule, asset, `Exited zone (${asset.assetType})`, nowMs),
          );
        }
        continue;
      }

      if (rule.ruleType === 'exclusion_breach') {
        if (!prev.inside && insideNow) {
          presenceMap.set(key, {
            inside: true,
            enteredAtMs: nowMs,
            lastAlertAtMs: nowMs,
          });
          newAlerts.push(
            buildAlert(
              rule,
              asset,
              `Exclusion zone breach at ${asset.speedKts.toFixed(1)} kts`,
              nowMs,
            ),
          );
        } else if (prev.inside && !insideNow) {
          presenceMap.set(key, {
            inside: false,
            enteredAtMs: 0,
            lastAlertAtMs: prev.lastAlertAtMs,
          });
        }
        continue;
      }

      if (rule.ruleType === 'speed_limit') {
        const limit = rule.maxSpeedKts ?? 12;
        if (insideNow && asset.speedKts > limit && (!prev.inside || cooldownElapsed)) {
          presenceMap.set(key, {
            inside: true,
            enteredAtMs: prev.inside ? prev.enteredAtMs : nowMs,
            lastAlertAtMs: nowMs,
          });
          newAlerts.push(
            buildAlert(
              rule,
              asset,
              `Speed ${asset.speedKts.toFixed(1)} kts exceeded ${limit} kt limit`,
              nowMs,
            ),
          );
        } else {
          presenceMap.set(key, {
            inside: insideNow,
            enteredAtMs: insideNow ? prev.enteredAtMs || nowMs : 0,
            lastAlertAtMs: prev.lastAlertAtMs,
          });
        }
        continue;
      }

      if (rule.ruleType === 'loiter_limit') {
        if (insideNow) {
          const enteredAt = prev.inside ? prev.enteredAtMs || nowMs : nowMs;
          const dwellMinutes =
            ((nowMs - enteredAt) / 60000) * Math.max(1, simSpeedMultiplier);
          const maxMin = rule.maxLoiterMinutes ?? 5;
          if (dwellMinutes >= maxMin && cooldownElapsed) {
            presenceMap.set(key, {
              inside: true,
              enteredAtMs: enteredAt,
              lastAlertAtMs: nowMs,
            });
            newAlerts.push(
              buildAlert(
                rule,
                asset,
                `Loitering inside zone (${dwellMinutes.toFixed(1)} min elapsed)`,
                nowMs,
              ),
            );
          } else if (!prev.inside) {
            presenceMap.set(key, {
              inside: true,
              enteredAtMs: nowMs,
              lastAlertAtMs: prev.lastAlertAtMs,
            });
          }
        } else if (prev.inside) {
          presenceMap.set(key, {
            inside: false,
            enteredAtMs: 0,
            lastAlertAtMs: prev.lastAlertAtMs,
          });
        }
      }
    }
  }

  return newAlerts;
}

function buildAlert(
  rule: GeofenceZone,
  asset: TrackAsset,
  reason: string,
  nowMs: number,
): SpatialAlertEvent {
  return {
    id: `alt-${nowMs}-${rule.id}-${asset.id}-${Math.random().toString(36).slice(2, 6)}`,
    ruleId: rule.id,
    ruleName: rule.name,
    ruleType: rule.ruleType,
    assetId: asset.id,
    assetName: asset.name,
    assetCallsign: asset.callsign,
    assetDomain: asset.domain,
    assetType: asset.assetType,
    fleetGroup: asset.fleetGroup,
    reason,
    severity: rule.severity,
    timestamp: new Date(nowMs).toISOString(),
    lat: asset.lat,
    lon: asset.lon,
    acknowledged: false,
  };
}
