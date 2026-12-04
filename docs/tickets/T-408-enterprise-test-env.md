# T-408: Enterprise test environment and promotion pipeline

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E1 Environment |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-007](T-007-env-profiles-branching.md) |
| Blocks | [T-407](T-407-internal-arcgis.md) |
| Agent | main agent |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Stand up enterprise_test on the on-prem host so the same image from develop can be promoted and verified.

## Context
- SPEC §5.8, §5.10, NFR-8
- `compose.enterprise.yml` (T-007)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- On-prem host prepared (Docker, users, disk), internal DNS name, internal CA certificate
- Proxy allows only the VPN subnet; egress allowlist configured
- Deploy job: pull image by SHA, migrate, health-check, rollback to previous SHA
- Secrets provisioned outside the repo

**Out**
- Production host (repeat with the same runbook at go-live)

## Acceptance criteria
- [ ] Merging `develop` → `enterprise_test` deploys the same image SHA that passed CI
- [ ] Access from outside the VPN subnet is refused
- [ ] Rollback to the previous SHA works

## Tests
- Executed deploy + rollback on the test host
