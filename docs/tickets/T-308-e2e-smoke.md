# T-308: Playwright E2E smoke suite

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-306](T-306-web-live-data.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Protect the critical user paths in CI.

## Context
- Compose stack with simulator enabled

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Scenarios: login per role, see tracks, create geofence, trigger and ack an alert, import shapefile, bookmark, switch basemap, logout
- Run against compose in CI

**Out**
- Load testing (T-405)

## Acceptance criteria
- [ ] Suite green in CI in < 10 min

## Tests
- The suite itself
