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
- **Must do (from T-307 audit):** in `e2e/playwright.config.ts`, set `ignoreHTTPSErrors` only when `E2E_BASE_URL` is unset or points at localhost/127.0.0.1 (CI uses its own CA or localhost)
- Reuse the T-307 Playwright setup (`e2e/playwright.config.ts`, `e2e/support.ts`, `make e2e`); credentials only from env/CI secrets
- Scenarios: login per role, see tracks, create geofence, trigger and ack an alert, import shapefile, bookmark, switch basemap, logout
- Run against compose in CI

**Out**
- Load testing (T-405)

## Acceptance criteria
- [ ] Suite green in CI in < 10 min

## Tests
- The suite itself
