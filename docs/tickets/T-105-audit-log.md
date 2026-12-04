# T-105: Audit log for all mutations

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | S (≤ 0.5 day) |
| Status | done (audit PASS) |
| Depends on | [T-104](T-104-rbac.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Record who changed what and when, append-only.

## Context
- `audit_log` table (T-102)
- SPEC NFR-6, NFR-9

See [SPEC.md](../../SPEC.md).

## Decisions (user, 2026-12-04)
- **Nobody can delete or edit audit rows**, not even System Admin (append-only, enforced by DB triggers + restricted runtime role).
- Audit rows store **only `user_id`** (no email/name). Identity lives in `users`, which a System Admin may delete or pseudonymise on a PDPA erasure request; old audit rows then point to an unidentifiable id. The erasure itself is audited.
- IPs stored truncated (IPv4 /24, IPv6 /48).
- Alerts: resolved alerts purged after 1 year (T-102/T-201); open/acknowledged alerts kept until resolved.

## Scope
**In**
- Service + dependency/middleware that writes action, entity, id, before/after (secrets redacted), user, ip, request id for every non-GET
- DB grants: app role has INSERT/SELECT only on `audit_log`
- `GET /audit` with filters (System Admin)

**Out**
- SIEM forwarding

## Acceptance criteria
- [x] Every mutation endpoint produces exactly one audit row
- [x] Secrets/passwords never appear in before/after
- [x] UPDATE/DELETE on audit_log fails for the app DB user

## Tests
- Integration helper reused by every module's tests

## Open audit findings (Low, not fixed per one-fix-round rule)
- 6to4 IPv6 (`2002::/16`) keeps the embedded full IPv4 → map `addr.sixtofour` to IPv4 before truncating.
- `vtc_app` password is set only on the first 0002 upgrade; a DB migrated without it stays NOLOGIN and rotation needs manual `ALTER ROLE` (with `log_statement=all` the bind param is logged) → add `vtc-admin set-app-password` or README note.
- Erased users keep their roles and can be re-activated via PATCH (still cannot log in) → clear roles on erase, refuse PATCH on erased rows.
- 429 responses while an account is locked are not audited (only one `login_locked` row).
- Audit filter is `user_id` but SPEC says `?user=` (`extra=forbid` → 422) → alias or update SPEC.
- Viewing/exporting the audit log is not itself audited; the generic post-response audit row only logs on failure (routes must call `audit()` themselves).
- New tables in later migrations need an explicit GRANT to `vtc_app` (tests catch a missing one).
- Smoke users `smoke-t105-*`, `smoke-new-*@vtc.local` left in the dev DB.
