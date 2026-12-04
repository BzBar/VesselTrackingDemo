# T-107: Port weather proxies with shared cache

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-106](T-106-safe-fetch.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Serve wind, marine and radar from FastAPI with Redis cache and graceful fallback.

## Context
- `server.ts` `fetchOpenMeteoGrid` (~229), `fetchOpenMeteoMarine` (~375), `fetchRainViewerRadar` (~450), fallback generators (~169, ~340)
- `WindGridPayload`, `MetOceanStation` types

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `GET /weather/wind|marine|radar` (Viewer)
- Upstream via `safe_fetch`; Redis cache 10 min, fallback cached 1 min, single-flight lock
- Payload shapes unchanged so the current UI works
- Grid bounds/size from config

**Out**
- Weather UI changes

## Acceptance criteria
- [ ] Contract tests against fixtures captured from the legacy server
- [ ] With egress blocked, fallback payload returned with `source: fallback-*`
- [ ] One upstream call under 50 concurrent requests

## Tests
- Integration with mocked upstream (respx); concurrency test
