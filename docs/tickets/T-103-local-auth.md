# T-103: Local authentication with sessions and AuthProvider abstraction

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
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
- [x] No HTTP path can create the first admin
- [x] N wrong passwords → lockout; counters survive API restart
- [x] Logout invalidates the session server-side
- [x] Cookie flags verified

## Tests
- Integration: login ok/fail, lockout, logout, CSRF reject, expiry

## Open audit findings (Low, not fixed per one-fix-round rule)
- CSRF enforced only inside `current_user` → deny-by-default router-level CSRF dependency (**moved into T-104 scope**).
- Roles cached in the session at login → read roles from DB per request (**moved into T-104 scope**).
- Known admin email can be kept locked out (5 bad tries / 15 min) → key hard lock on (account, ip) with a looser account threshold, or add a break-glass `vtc-admin unlock` CLI.
- `dummy_hash()` built lazily → one-time timing signal per process; compute at startup.
- Cookies lack `__Host-` prefix (sibling-subdomain cookie planting) → `__Host-vtc_session`, `__Host-vtc_csrf` when Secure.
- A legitimate login that reserved before the lock and succeeds after it clears the attacker-set lock (auth.py:257).
- Smoke user `smoke-…@vtc.local` left in the dev DB (dev only).
