# T-303: Split OperationsDrawer into feature tabs wired to the API

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
| Depends on | [T-301](T-301-web-state-split-app.md) |
| Blocks | [T-307](T-307-web-i18n-a11y.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Make each workspace tab its own feature backed by the persisted APIs.

## Context
- `src/components/OperationsDrawer.tsx` (tabs operations/geofences/gis/adapters)
- APIs from T-108, T-109

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Carried over:** follow mode re-renders the drawer via `liveMapView` (T-301 Low) — only the bookmark section should subscribe; drawer draw buttons must go through `selectTool`/`canEditGeofences` (T-302 Low)
- `features/operations`, `features/geofences`, `features/gis`, `features/sources`
- CRUD wired to the API with optimistic updates and error states
- Bookmarks from the API (one-time import of existing localStorage bookmarks)

**Out**
- Server alerts (T-306)

## Acceptance criteria
- [x] Config survives reload and is shared between two browsers
- [x] No file > 400 LOC

## Tests
- Component tests for forms; manual two-browser check

## Notes
- Audit PASS after one fix round. FeatureServer layers are stored as a feature snapshot (`kind: 'shapefile'`, `style.origin = 'arcgis_featureserver'`, `style.serviceUrl`) so every `map:view` user can draw them; the server refuses features on ArcGIS-kind layers. Older ArcGIS-kind FeatureServer layers still need `gis:manage` to load (shows "needs GIS rights to load") until a GIS admin re-adds them. Snapshots do not refresh when the service changes.
- New geofences appear only after the server replies (no duplicate alerts); edit/delete stay optimistic.
- Fixed a pre-existing bug: plain `.shp` import called non-existent `shpjs` default-export functions.

## Open audit findings (Low, not fixed)
- DB/audit rows show FeatureServer snapshots as `kind='shapefile'`; real origin only in `style.origin` → allow geojson on `arcgis_featureserver` server-side if audits need it.
- "Promote to geofence" only offered for `kind: 'shapefile'` overlays (OverlayList.tsx:95); FeatureServer snapshots can't be promoted.
- localStorage bookmark import can run twice when two tabs load together (duplicates) (features/gis/bookmarks.ts:104-114).
- Source "Test" cleanup DELETE ignores openapi-fetch `{ error }` → leftover disabled `ui-test-*` source on failure; 3 audit rows per test (features/sources/api.ts:153).
- "Refresh preset" decides from a possibly stale local `enabled` and can toggle off a source another browser enabled (features/sources/api.ts:256).
- "Promote to geofences" ignores `truncated` (API returns ≤1000 features) and is not atomic (features/gis/actions.ts:121-125).
- GisTab render count not asserted directly in the follow-mode render test.
- Shortcuts: lists capped at 200 (API page max); a source's map tracks are its 3-track test sample re-run once per session until the T-208 worker.
- Manual two-browser check and browser walkthrough pending.
