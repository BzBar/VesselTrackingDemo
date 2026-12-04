# T-404: Backup/restore and network access runbooks

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E3 Go-live readiness |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-006](T-006-docker-compose.md) |
| Blocks | None |
| Agent | main agent |
| Audit | not required |

## Goal
Make the on-prem install recoverable and its access model documented.

## Context
- SPEC §5.8, NFR-5, NFR-8

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Scheduled `pg_dump` (or pgBackRest) + retention; Redis AOF settings
- `docs/runbooks/{backup,restore,upgrade,network-access}.md`: internal DNS, internal CA cert rotation, VPN subnet allow-list, egress allowlist changes

**Out**
- Automatic failover

## Acceptance criteria
- [ ] Restore drill from backup to a clean host documented with timings (RPO/RTO)

## Tests
- Executed drill
