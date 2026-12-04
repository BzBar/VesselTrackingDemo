# T-402: Observability stack

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E3 Go-live readiness |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-101](T-101-fastapi-skeleton.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
See health, throughput and errors across services.

## Context
- SPEC §5.9, NFR-11

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- OpenTelemetry for FastAPI, httpx, SQLAlchemy, redis in api and worker; Prometheus metrics endpoint
- Compose profile `observability`: OTel collector, Prometheus, Grafana, Loki
- Dashboards: ingest rate per source, fusion lag, WS clients, geofence latency, upstream errors, PG/Redis
- Alert rules for the above

**Out**
- External paging integration

## Acceptance criteria
- [ ] Dashboards populated from a running simulator stack
- [ ] Stopping a source raises an alert

## Tests
- Manual
