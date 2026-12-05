# T-402: Observability stack

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E3 Go-live readiness |
| Size | M (≤ 1 day) |
| Status | done |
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
- [x] Dashboards populated from a running simulator stack
- [x] Stopping a source raises an alert

## Tests
- Manual

## Notes
- Verified live with `make up-obs`: all scrape targets up; dashboard panels return data; Loki logs and Tempo traces from api and worker; proxy returns 404 for `/metrics`. Alert check used an unreachable receiver source (`SourceStopped`, `AdapterRestarting`, `UpstreamErrors` fired). A simulator that delivered and then stopped is covered only by the promtool unit test.
- Audit fix (Medium): traced outbound calls drop the URL query from span attributes and send no trace headers to external feeds (no cross-process propagation). Verified by test, not live.
- Regression fix (after commit `e32d678`): the empty `CompositePropagator` made `extract()` return None, so with tracing on (`make up-obs`) every traced API request returned 500 (login broken). Replaced with `_NoPropagation` (returns the current context). Test covers an inbound traced request; verified live: login 200, traces in Tempo, no client-supplied trace ids.

## Open audit findings (Low, not fixed)
- Loki runs on the image's default config with no retention → logs grow until the disk fills; mount a config with `retention_period` + compactor.
- `compose.yml` comment says only the proxy reaches fastapi:8000; prometheus and otel-collector are now on `data` too → list the trusted peers.
- Alloy mounts the Docker socket (root-equivalent; `:ro` doesn't limit the API) → optional docker-socket-proxy (containers/logs only).
- Worker metrics server binds 0.0.0.0:9464; fine in compose (not published), exposed on the LAN when run on a host → `addr` setting or document.
- Not verified: postgres/redis exporter probe endpoints; duplicate `GRAFANA_ADMIN_PASSWORD` line appended by `make up-obs`. Postgres exporter runs as `vtc_app` (no `pg_monitor` stats). Redis spans per fusion tick with no sampling → high trace volume, occasional export timeouts.
