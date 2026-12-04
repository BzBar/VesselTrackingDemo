# T-110: Web: login, generated API client, role-aware UI

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-103](T-103-local-auth.md), [T-004](T-004-web-app-move.md) |
| Blocks | [T-301](T-301-web-state-split-app.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Replace the passcode gate with real login and a typed client generated from FastAPI.

## Context
- `src/components/AdminGatePanel.tsx`
- `App.tsx` admin state (~158–200) and raw `fetch` calls (~520–660)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `make gen-client`: openapi-typescript + openapi-fetch into `apps/web/src/api/`; CI fails if stale
- TanStack Query setup; CSRF header
- Login page, `/auth/me` session check, logout
- Hide/disable features by permission (server stays the authority)
- User management screen (System Admin)
- Point existing weather/ArcGIS/source calls to `/api/v1`; retire `legacy/server.ts`

**Out**
- Live tracks over WS (T-306)

## Acceptance criteria
- [x] No token stored in JS
- [x] Unauthenticated user sees only the login page
- [x] Viewer cannot see admin tabs; direct API calls return 403
- [x] Legacy server removed

## Tests
- Component tests for permission gating; manual role walkthrough

## Open audit findings (Low, not fixed)
- Source "Test/Add" creates a temporary disabled source, tests it, then deletes it; a 4xx/5xx on the DELETE leaves a `ui-test-*` source (with encrypted secret) behind silently (App.tsx:607) → check `response.ok` and warn. Audit rows create/test/delete are accepted.
- `me` cached with `staleTime: Infinity` → own role changes show only after reload (server still enforces).
- Managed APIs show at most the 3-track sample; managed-API toggles are local only; custom MetOcean endpoints show an error (presets use /weather/marine|radar).
- Smoke account `smoke-t110@vtc.test` disabled in the dev DB; unused `ADMIN_*` lines may remain in local `infra/compose/.env`.
- Manual browser role walkthrough pending (user).
