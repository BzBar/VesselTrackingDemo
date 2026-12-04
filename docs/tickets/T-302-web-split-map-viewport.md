# T-302: Split ThailandMapViewport into Leaflet layer modules

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
| Depends on | [T-301](T-301-web-state-split-app.md) |
| Blocks | [T-304](T-304-web-basemap-config.md), [T-305](T-305-web-leaflet-performance.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Turn the 1.9k-LOC map component into composable layers and tools.

## Context
- `src/components/ThailandMapViewport.tsx`

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `map/layers/{basemap,seamarks,tracks,trails,facilities,geofences,gisOverlays,weather}`
- `map/tools/{measure,draw,bookmarks,follow}` (measure keeps using TS `spatialMath`)

**Out**
- Performance work (T-305)

## Acceptance criteria
- [x] Same features work; no file > 400 LOC

## Tests
- Manual checklist; Vitest for tool helpers

## Open audit findings (Low, not fixed)
- No test for geofence click-to-edit gating (`canEdit` false/true) or the `selectTool` draw gate (layers.test.tsx).
- Cleanup tests don't tick after unmount; `FollowTool` has no cleanup test → after `unmount()`, `advanceTracks()` and assert nothing moves.
- Marker removal when an asset disappears (managed feed disabled) is untested (tracks.ts:154-157).
- `useAlertingAssetIds`, `createArcGisMapServerLayer` exported but only used locally.
- Pre-existing: `OperationsDrawerContainer.tsx:65` sets draw mode via `setToolMode`, bypassing the `canEditGeofences` UI check (server still enforces) → fix in T-303.
- Basemaps still hard-coded in `map/layers/basemap.ts` → T-304. Browser visual check (stacking, rotor animation, flyTo) pending.
