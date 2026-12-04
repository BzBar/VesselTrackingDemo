# T-109: CRUD APIs: geofences, bookmarks, GIS layers, basemaps, sources

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
| Depends on | [T-104](T-104-rbac.md) |
| Blocks | [T-304](T-304-web-basemap-config.md), [T-208](T-208-geofence-worker.md), [T-406](T-406-security-review.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Persist all configuration that is lost on refresh today.

## Context
- G8; `App.tsx:116-131` (geofences, gisLayers, managedApis, extentBookmarks in state/localStorage)
- `GeofenceZone`, `GisOverlayLayer`, `ExtentBookmark`, `ManagedApiSource` types
- `shapefileParser.ts` (behaviour to match)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `/geofences` CRUD + `POST /geofences/import/shapefile` (pyshp + pyproj, size/feature limits)
- `/bookmarks` CRUD (personal + shared)
- `/gis/layers` CRUD; features in `gis_features`; `GET .../features?bbox=`
- `/basemaps` CRUD (ArcGIS MapServer or XYZ, default per theme)
- `/sources` CRUD (secrets write-only)
- Publish `config.changed` on Redis for the worker

**Out**
- Frontend wiring (T-303, T-304)

## Acceptance criteria
- [x] Permissions per SPEC §5.7
- [x] Geometry validated (closed rings, WGS84 bounds, max vertices)
- [x] Every mutation audited
- [x] OpenAPI exposes all schemas

## Tests
- Integration per resource incl. invalid geometry and permission denial; shapefile import with the sample corridor file

## Open audit findings (Low, not fixed)
- `NaN`/`Infinity` in `config`, `style` and feature properties pass JSON parsing, then JSONB rejects them → generic 500 instead of 422 (sources.py:79, layers.py:46,105) → finite check / `allow_inf_nan=False`.
- A theme-specific default basemap does not demote a `theme=None` ("any") default → a theme can have two defaults (basemaps.py:63) → document precedence or demote both.
- Deletes are fetch-then-delete without a row lock → concurrent deletes write two audit rows and publish twice (geofences.py:189, bookmarks.py:134, layers.py:254) → `with_for_update`.
- Shapefile upload limited by the global 2 MB body limit (ticket said 10 MB) → per-route limit in middleware + nginx if real files are larger.
- Last write wins (no version column).
- `config.changed` is fire-and-forget → worker (T-208) must also reload on start and on a timer.
- `crud.py` imports private `_host_port`/`_norm_host` from safe_fetch → make them public helpers.
- No sample corridor shapefile in the repo; tests build one with pyshp.
