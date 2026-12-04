# T-104: RBAC dependencies, permission matrix, user management

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-103](T-103-local-auth.md) |
| Blocks | [T-105](T-105-audit-log.md), [T-108](T-108-arcgis-feed-proxy.md), [T-109](T-109-config-crud.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Enforce the role/permission matrix in SPEC §5.7 on every endpoint.

## Context
- SPEC §5.7 permission table
- Roles: Viewer, Dispatcher, GIS Admin, System Admin
- **Must do (from T-103 audit):** (1) CSRF deny-by-default: router-level dependency on `/api/v1` for non-safe methods with an explicit exemption list (login/csrf); (2) resolve roles from the DB on each request (not the login-time session copy) so role changes and disabled users take effect immediately.

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Permission enum + role→permission map in one module
- `require(permission)` FastAPI dependency; deny by default (router-level dependency + explicit `public` marker)
- Users endpoints: list/create/update/disable, assign roles (System Admin)
- Prevent removing the last System Admin

**Out**
- Fleet-group row-level visibility (SPEC §9.3 Q4)

## Acceptance criteria
- [x] Test enumerates all routes: each has a permission or is marked public
- [x] Matrix test: each role × permission returns 2xx/403 as expected

## Tests
- Integration: matrix test, last-admin protection

## Open audit findings (Low, not fixed per one-fix-round rule)
- Routes with only `Depends(current_user)` count as "authenticated" without a permission → accept only an explicit allowlist (/auth/me, /auth/logout).
- A catch-all-parameter mount (`app.mount("/{x}", ...)`) still passes `check_routes` → refuse non-API routes whose path contains `{`.
- No concurrency test for two admins demoting each other (expect one 200, one 409).
- `RoleKey` (users.py), `db.models.ROLES` and `rbac.ROLE_PERMISSIONS` keys duplicated without a consistency test.
- Login builds its own roles query instead of reusing `users_with_roles()`.
- test_rbac imports test_auth fixtures (F401/F811 ignore) → move to `tests/conftest.py`.
- T-207 needs a WebSocket variant of the session check (`current_user` takes a `Request`).
- Smoke users `smoke-admin-…@`, `smoke-viewer-…@vtc.local` left in the dev DB.
