# T-207: WebSocket gateway with bbox subscriptions

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-206](T-206-fusion-latest-state.md), [T-103](T-103-local-auth.md) |
| Blocks | [T-306](T-306-web-live-data.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Push live tracks and alerts to browsers instead of polling.

## Context
- SPEC §5.5, §6.2 WS events
- NFR-2, NFR-3

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- FastAPI WebSocket `/ws`: session cookie + Origin check at handshake, permission check
- WS handshake: session auth + Origin allowlist check (CSRF middleware skips websocket scopes) — from T-104 audit
- `subscribe {bbox, filters}` → snapshot via `GEOSEARCH`, then 1 s throttled deltas from Redis pub/sub
- `GET /tracks?bbox=` and `GET /tracks/{id}` (with trail) REST endpoints
- Works with multiple Uvicorn workers; per-connection rate limit; heartbeat

**Out**
- Client wiring (T-306)

## Acceptance criteria
- [ ] Unauthenticated or cross-origin socket rejected
- [ ] 100 clients × 2k tracks, p95 end-to-end < 2 s (T-405 harness)
- [ ] Moving the bbox only sends tracks inside it

## Tests
- Integration with websocket test clients; perf smoke
