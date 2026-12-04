# T-405: Load test against NFRs

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E3 Go-live readiness |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-306](T-306-web-live-data.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Prove NFR-1..4 on the on-prem host and size it.

## Context
- NFR-1..4; simulator (T-202)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Locust scenarios: 2k tracks, 100 WS clients panning, REST CRUD mix
- Report with bottlenecks and host sizing

**Out**
- Fixing every bottleneck (follow-up tickets)

## Acceptance criteria
- [ ] Report in `docs/perf/` with pass/fail per NFR

## Tests
- The load run
