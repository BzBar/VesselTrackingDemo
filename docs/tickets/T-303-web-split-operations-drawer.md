# T-303: Split OperationsDrawer into feature tabs wired to the API

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | L (≤ 2 days) |
| Status | todo |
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
- [ ] Config survives reload and is shared between two browsers
- [ ] No file > 400 LOC

## Tests
- Component tests for forms; manual two-browser check
