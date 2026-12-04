# T-302: Split ThailandMapViewport into Leaflet layer modules

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | L (≤ 2 days) |
| Status | todo |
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
- [ ] Same features work; no file > 400 LOC

## Tests
- Manual checklist; Vitest for tool helpers
