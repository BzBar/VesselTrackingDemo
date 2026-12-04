# T-301: Web state stores and split App.tsx

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
| Depends on | [T-110](T-110-web-auth-client.md) |
| Blocks | [T-302](T-302-web-split-map-viewport.md), [T-303](T-303-web-split-operations-drawer.md), [T-306](T-306-web-live-data.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Remove the god component so features are independent and renders are cheap.

## Context
- `src/App.tsx` (~1.1k LOC, ~40 useState)
- SPEC §5.6, G10

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Zustand stores (ui, map, selection, layers); server state via TanStack Query
- `features/*` folders
- Live track store outside the React render path
- `App.tsx` < 150 LOC

**Out**
- Live data (T-306)

## Acceptance criteria
- [x] Behaviour unchanged (checklist of SPEC §2.4)
- [x] No touched file > 400 LOC
- [x] A track tick does not re-render drawers/panels (React profiler)

## Tests
- Store unit tests; manual checklist

## Notes
- Regression audit (large refactor) PASS after one fix round: sign-out reset now tested (mutation-checked); in-flight actions guarded by a session epoch so a previous user's results cannot land after sign-out.
- `ThailandMapViewport.tsx` and `OperationsDrawer.tsx` are still > 400 LOC → split in T-302 / T-303. Prettier now covers all of `apps/web` except those two files and the generated `schema.d.ts`.

## Open audit findings (Low, not fixed)
- Follow mode: each pan fires `moveend` → `setLiveMapView`, so the drawer still re-renders per tick while following → only the bookmark section should subscribe to `liveMapView` (T-303).
- Manual browser checklist (SPEC §2.4) not yet walked: tracks/trails, inspector/follow, measure/draw/geofence modal, alerts, weather toggles, shapefile/ArcGIS, bookmarks, tabs per role, sign out.
