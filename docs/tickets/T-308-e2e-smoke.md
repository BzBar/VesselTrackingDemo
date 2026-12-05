# T-308: Playwright E2E smoke suite

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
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

## Notes
- Audit PASS (no High/Medium). 12 smoke tests (`e2e/smoke.spec.ts`) + the T-307 axe suite: role tabs/buttons ×4, live tracks, GIS admin draws an exclusion zone, dispatcher acks the alert, viewer sees it without ack/resolve, shapefile import (own fixture `e2e/fixtures/zone.zip` from `make_shapefile.py`), bookmark save/recall, basemap switch, logout (socket closed, `/auth/me` 401).
- Global setup creates role users via `POST /users` (random passwords, env only) and its own simulator source; teardown resolves/deletes what the run created and erases its users (users/alerts can't be deleted by design).
- CI job `e2e` (after python + web, timeout 15 min): masked generated secrets, `make up` + `up --wait`, vtc-admin bootstrap, `make e2e`, report/traces/compose log uploaded on failure, `down -v` always.
- Local: 4 consecutive full runs 14/14 green (~40–45 s each). **Acceptance "green in CI in < 10 min" unverified** — the job has not run on GitHub yet (cold image builds, estimated 9–13 min).

## Open audit findings (Low, not fixed)
- Failure artifacts (HTML report, traces) contain the run's throwaway passwords and session cookies (stack is runner-local and destroyed in the same job) → drop traces from the upload or document.
- Global setup doesn't check the target: pointed at production with real admin credentials it would create users and a live exclusion zone → refuse unless `/api/v1/config/public` reports the simulator enabled.
- Teardown stops at the first failed call; alerts raised on pre-existing zones are not resolved → per-step try/catch, delete the source first.
- A CI retry draws a second zone with the same name and the heading check matches two elements → include `test.info().retry` in the name.
- `clickOffTracks` hover-then-click can race a moving track (retries soften it). Actions pinned by tag, not SHA.
- Dev DB leftovers from local runs: 24 erased e2e users, ~83 resolved alerts, disabled admin `e2e-admin-a1e644@vtc.test`.
