# T-107: Port weather proxies with shared cache

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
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
- [x] Contract tests against fixtures captured from the legacy server
- [x] With egress blocked, fallback payload returned with `source: fallback-*`
- [x] One upstream call under 50 concurrent requests

## Tests
- Integration with mocked upstream (respx); concurrency test

## Open audit findings (Low, not fixed)
- safe_fetch tries only the first vetted address (`answers[0]`) → try each in turn with a per-address connect timeout (T-106 code).
- Cache key `weather:{feed}` ignores grid settings → stale wind grid for ≤10 min after a `WEATHER_*` change.
- Waiters poll Redis every 50 ms → raise `POLL_S` to 0.1–0.2 s.
- Unset `EGRESS_ALLOWLIST` falls back to the dev list outside compose (fail-open) → production guard must require it explicitly.
- Web still calls legacy `/api/weather/thailand-*` until T-110 adds the authenticated client. Legacy `?refresh=1` dropped; radar live TTL 10 min (legacy 5).
- Marine timeouts seen in smoke (~5.3 s) were a transient IPv4 connect stall, not IPv6; fallback handled it. Not reproduced.
