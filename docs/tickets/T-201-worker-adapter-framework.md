# T-201: Worker adapter framework

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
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
- [x] Toggling a source starts/stops its adapter within 10 s
- [x] A crashing adapter does not affect others
- [x] Alert retention purge runs daily and is covered by a test

## Tests
- Unit with fake adapters; integration with Redis + PG

## Notes
- Audit PASS (no High/Medium). Queue policy: drop-oldest (newer positions supersede older; blocking would stall every adapter). Reconcile on start, on any `config.changed` (bursts coalesced) and every 30 s. Daily purge guarded by Redis `SET NX EX` on a UTC date key (2-day TTL, released on failure, retried hourly).
- Worker now runs in every stack (no compose profile); with an empty REGISTRY it only reconciles and purges. SPEC `health()` dropped in favour of context/supervisor-tracked health. `secret_enc` not decrypted yet (T-205).

## Open audit findings (Low, not fixed)
- Worker inherits all of `*app-env` (SESSION_SECRET, OIDC_CLIENT_SECRET, ARCGIS_TOKENS) → own minimal env (**must do in T-202**).
- `safe_error` only strips secrets inside `scheme://` URLs → also redact `bearer|token|key|secret|password` patterns and the decrypted secret value (**must do in T-203/T-205**).
- Heartbeat touched even when reconcile fails (liveness only, not readiness).
- Healthcheck hardcodes `/tmp/vtc-worker.heartbeat` while `WORKER_HEARTBEAT_FILE` is configurable.
- Worst-case shutdown (5 s stop + 5 s drain) exceeds compose's 10 s default → `stop_grace_period: 15s` (**do in T-202**).
- "ok" vs "error" health reports race in separate sessions (ms window); an adapter swallowing CancelledError could run twice → per-source lock + document the TrackAdapter contract.
- Killed mid-purge → that day's purge skipped (acceptable, untested).
- Dev DB leftovers: source `smoke-t201-sim` (disabled), admins `smoke-t201*-*@vtc.local`.
