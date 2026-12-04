# T-003: Port domain logic to Python with shared fixtures

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | L (≤ 2 days) |
| Status | todo |
| Depends on | [T-002](T-002-monorepo-scaffold.md) |
| Blocks | [T-004](T-004-web-app-move.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Make the geofence engine, spatial math and feed normalizers available to the Python server, proven equal to the TS originals.

## Context
- `src/utils/spatialMath.ts` (haversine, bearing, move along bearing, point-in-geometry, polygon area, coord format)
- `src/utils/geofenceEngine.ts` (`assetMatchesRule`, `evaluateGeofences`, `ZonePresenceState`)
- Feed normalizers in `server.ts` `/api/feeds/test` (~639–1030: OpenSky, ADS-B v2, generic JSON)
- `src/types/tracking.ts`
- `src/data/thailandFleetSeed.ts` (scenario data)
- SPEC §6.3, §6.4, §7 shared fixtures

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Generate `packages/fixtures/*.json` test vectors from the current TS code (script kept in repo): distances, bearings, moves, point-in-polygon/circle incl. edges, areas, DD/DM/DMS, geofence scenarios for all 4 rule types × target modes incl. cooldown and loiter
- `vtc_domain`: Pydantic models (`TrackAsset`, `GeofenceZone`, `NormalizedTrack`, ...), `spatial.py` (Shapely/pyproj where helpful), `geofence.py` (same state machine, real time instead of sim multiplier), `normalizers.py`
- pytest consuming all fixtures; Vitest consuming the same fixtures against TS `spatialMath.ts`

**Out**
- Changing algorithm behaviour
- Removing TS geofence engine from web (T-306)

## Acceptance criteria
- [ ] All fixture tests pass in both languages (tolerance stated per metric, e.g. 1e-6 NM)
- [ ] `vtc_domain` coverage ≥ 90%, mypy --strict clean
- [ ] No I/O in `vtc_domain`

## Tests
- pytest + Vitest on shared fixtures
