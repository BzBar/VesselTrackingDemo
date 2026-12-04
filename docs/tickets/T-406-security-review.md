# T-406: Security review and fixes

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E3 Go-live readiness |
| Size | L (≤ 2 days) |
| Status | todo |
| Depends on | [T-109](T-109-config-crud.md), [T-208](T-208-geofence-worker.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Independent check against OWASP ASVS L2 before go-live.

## Context
- SPEC §3 gaps G1–G7, NFR-7, NFR-8

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `audit-agent` review + pip-audit, pnpm audit, Trivy image scan
- Fix High/Medium findings (one fix round per CLAUDE.md); list Low
- Threat model doc incl. VPN-only access and egress

**Out**
- External pentest (organise separately)

## Acceptance criteria
- [ ] No open High/Medium findings
- [ ] Scan results attached

## Tests
- Re-run audit after fixes
