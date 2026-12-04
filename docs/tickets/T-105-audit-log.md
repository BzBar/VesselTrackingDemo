# T-105: Audit log for all mutations

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | S (≤ 0.5 day) |
| Status | todo |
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
- [ ] Every mutation endpoint produces exactly one audit row
- [ ] Secrets/passwords never appear in before/after
- [ ] UPDATE/DELETE on audit_log fails for the app DB user

## Tests
- Integration helper reused by every module's tests
