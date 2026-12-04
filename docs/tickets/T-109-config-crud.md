# T-109: CRUD APIs: geofences, bookmarks, GIS layers, basemaps, sources

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | L (≤ 2 days) |
| Status | todo |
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
- [ ] Permissions per SPEC §5.7
- [ ] Geometry validated (closed rings, WGS84 bounds, max vertices)
- [ ] Every mutation audited
- [ ] OpenAPI exposes all schemas

## Tests
- Integration per resource incl. invalid geometry and permission denial; shapefile import with the sample corridor file
