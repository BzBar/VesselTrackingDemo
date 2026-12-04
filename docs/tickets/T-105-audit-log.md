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
