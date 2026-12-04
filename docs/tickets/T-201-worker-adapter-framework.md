# T-201: Worker adapter framework

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-102](T-102-db-schema-migrations.md) |
| Blocks | [T-202](T-202-simulator-adapter.md), [T-203](T-203-free-api-adapters.md), [T-206](T-206-fusion-latest-state.md), [T-204](T-204-receiver-adapters.md), [T-205](T-205-commercial-adapter.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
A pluggable asyncio runtime for every track source.

## Context
- SPEC §6.3 `TrackAdapter`, `NormalizedTrack`
- `data_sources` table; `config.changed` channel (T-109)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `apps/worker`: adapter registry, supervised asyncio tasks with restart/backoff, start/stop on DB changes
- In-process queue to fusion (bounded, backpressure)
- Per-source health → `data_sources.last_ok_at/last_error` + `source.status` pub/sub
- Graceful shutdown (SIGTERM)
- Daily maintenance job: call `purge_expired_alerts()` (from T-102) once a day (NFR-6 alerts retention); log/metric rows purged; single-run guard via Redis or PG advisory lock

**Out**
- Concrete adapters (T-202–T-205)
- Fusion (T-206)

## Acceptance criteria
- [ ] Toggling a source starts/stops its adapter within 10 s
- [ ] A crashing adapter does not affect others
- [ ] Alert retention purge runs daily and is covered by a test

## Tests
- Unit with fake adapters; integration with Redis + PG
