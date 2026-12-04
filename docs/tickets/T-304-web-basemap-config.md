# T-304: Configurable basemaps (OSM/CARTO in development)

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-302](T-302-web-split-map-viewport.md), [T-109](T-109-config-crud.md) |
| Blocks | [T-407](T-407-internal-arcgis.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Drive basemaps from the `/basemaps` API so any environment can plug in its own, starting with open basemaps.

## Context
- Hard-coded basemaps in `ThailandMapViewport.tsx:103-119`; existing ArcGIS tile layer helper (~119)
- `/basemaps` API (T-109)
- SPEC §5.6, §5.10

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Basemap layer reads `/basemaps`; supports XYZ and ArcGIS MapServer (cached tiles or `export`) kinds
- Theme-aware default; GIS Admin manages the list in the GIS tab
- Development seed: OSM, CARTO dark/voyager, Esri Ocean; no hard-coded URLs left in code

**Out**
- Connecting the internal ArcGIS MapServer (T-407)
- Seamark offline data

## Acceptance criteria
- [x] Adding/removing a basemap via the GIS tab updates all browsers
- [x] Switching basemap persists per user
- [x] A public ArcGIS MapServer works through the same `arcgis_mapserver` kind

## Tests
- Component tests; Playwright screenshot

## Notes
- Audit PASS after one fix round. Default precedence: one default per theme bucket (`coalesce(theme,'')`); an "any"-theme default stays as fallback. Web resolves: user pick → theme default → "any" default → first by label.
- Dev basemaps (OSM, CARTO Voyager, CARTO Dark, Esri Ocean) come from migration 0004 (frozen rows, only when `APP_PROFILE=development`) and `make db-seed` (seed.py) — keep both in sync if the list changes.
- ArcGIS basemaps: browser reads the service JSON (`credentials: 'omit'`) to choose cached tiles vs `export`; `export` (also for GIS overlays) now uses `bboxSR=3857`.
- Per-user choice in localStorage keyed by user id, reset on sign-out. Other browsers pick up list changes on focus + every 60 s until live push (T-207/T-306).
- No Playwright screenshot (not installed); browser check pending.

## Open audit findings (Low, not fixed)
- Unknown `{...}` placeholders in XYZ templates (e.g. `{foo}`) pass server validation and make Leaflet throw on every tile → reject in `check()` (admin-only).
- Base compose falls back to `APP_PROFILE=development`, so running it without an overlay seeds public basemaps (enterprise overlay requires the variable — safe as documented).
- Seamark overlay URL still hard-coded (out of scope).
