# T-101: FastAPI skeleton with hardening

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-006](T-006-docker-compose.md) |
| Blocks | [T-007](T-007-env-profiles-branching.md), [T-102](T-102-db-schema-migrations.md), [T-106](T-106-safe-fetch.md), [T-402](T-402-observability.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Stand up the Python API with config validation, logging, health and security middleware.

## Context
- `legacy/server.ts` (from `server.ts`)
- SPEC §5.3, §6.5, gaps G2, G6, G13

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `apps/api` FastAPI app factory, `/api/v1` router, Uvicorn with uvloop/httptools
- pydantic-settings: refuse to start without `SESSION_SECRET` (≥32 bytes), `SECRETS_KEY`, `DATABASE_URL`, `REDIS_URL`
- structlog JSON logs with request id
- `/healthz`, `/readyz` (PG + Redis)
- Security headers middleware (CSP, HSTS, nosniff, frame-ancestors), CORS allowlist, `TrustedHostMiddleware`, body size limit, exception handlers without stack traces
- OpenAPI at `/api/docs` (disabled when `APP_ENV=production`)

**Out**
- Feature endpoints

## Acceptance criteria
- [ ] Missing required env → process exits with a clear message
- [ ] `/readyz` returns 503 when PG is down
- [ ] Security headers present (test)
- [ ] mypy --strict clean

## Tests
- pytest + httpx AsyncClient: health, readiness, headers, validation error shape
