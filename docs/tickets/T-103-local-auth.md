# T-103: Local authentication with sessions and AuthProvider abstraction

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | L (≤ 2 days) |
| Status | todo |
| Depends on | [T-102](T-102-db-schema-migrations.md) |
| Blocks | [T-104](T-104-rbac.md), [T-110](T-110-web-auth-client.md), [T-207](T-207-ws-gateway.md), [T-401](T-401-entra-id-oidc.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Replace the shared passcode with per-user login, ready to plug in OIDC later.

## Context
- `server.ts` admin flow: `/api/admin/claim` (G1), HMAC token (G2), in-memory revocation and rate limit (G7)
- `src/components/AdminGatePanel.tsx`
- SPEC §5.7
- **Must fix first (from T-101 audit):** client IP for rate limits/lockout/audit must not be spoofable: nginx fastapi location `proxy_set_header X-Forwarded-For $remote_addr;` and put proxy↔fastapi on their own network.

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `AuthProvider` protocol + `LocalAuthProvider` (argon2-cffi, argon2id)
- Sessions in Redis; cookie `HttpOnly; Secure; SameSite=Lax`; idle + absolute timeout; rotate on login
- CSRF double-submit for state-changing requests
- Login rate limit + account lockout in Redis; password policy
- CLI `uv run vtc-admin create-admin` for bootstrap; no HTTP claim
- `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`

**Out**
- Permission enforcement (T-104)
- OIDC (T-401)

## Acceptance criteria
- [ ] No HTTP path can create the first admin
- [ ] N wrong passwords → lockout; counters survive API restart
- [ ] Logout invalidates the session server-side
- [ ] Cookie flags verified

## Tests
- Integration: login ok/fail, lockout, logout, CSRF reject, expiry
