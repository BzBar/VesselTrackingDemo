# T-304: Configurable basemaps (OSM/CARTO in development)

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | M (≤ 1 day) |
| Status | todo |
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
- [ ] Adding/removing a basemap via the GIS tab updates all browsers
- [ ] Switching basemap persists per user
- [ ] A public ArcGIS MapServer works through the same `arcgis_mapserver` kind

## Tests
- Component tests; Playwright screenshot
