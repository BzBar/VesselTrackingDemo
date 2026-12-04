# T-006: Docker Compose for the on-prem stack

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | M (≤ 1 day) |
| Status | done (verified on Rancher Desktop) |
| Depends on | [T-002](T-002-monorepo-scaffold.md) |
| Blocks | [T-007](T-007-env-profiles-branching.md), [T-101](T-101-fastapi-skeleton.md), [T-404](T-404-ops-runbooks.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
One command brings up the stack locally and on the on-prem host.

## Context
- SPEC §5.1, §5.8, §6.5
- `.env.example`

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `infra/compose/docker-compose.yml`: proxy (Nginx or Caddy, TLS with dev self-signed / internal CA cert), web (static), api, worker, postgres (postgis/postgis:16), redis (AOF)
- Multi-stage images (uv for Python, pnpm for web), non-root, healthchecks
- Proxy config: allow-list source CIDR (VPN subnet) via env, `TrustedHost` names
- `.env.example` with all SPEC §6.5 variables
- `make up/down/logs`

**Out**
- Observability profile (T-402)
- Backups (T-404)

## Acceptance criteria
- [x] `make up` → app reachable over HTTPS on the proxy
- [x] Requests from a non-allowed CIDR get 403 at the proxy
- [x] `SELECT postgis_version()` works; containers healthy after restart

## Tests
- Manual compose up/down; healthcheck status

## Verification (2026-12-04, Rancher Desktop / Docker 29.9 arm64)
- `make certs OPENSSL=/usr/bin/openssl && make up`: 7 services healthy (proxy, web, api, fastapi, postgres, redis, mailpit)
- HTTPS proxy: `/` 200, legacy `/api/health` ok, fastapi `/healthz`, `/readyz` (postgres ok, redis ok), `/api/v1/config/public`; plain HTTP on 8443 → 400
- `ALLOWED_CIDRS=10.255.255.0/24` → 403; restored → 200
- `postgis_version()` = 3.5; redis `appendonly yes`; all healthy after `compose restart`; worker image builds
