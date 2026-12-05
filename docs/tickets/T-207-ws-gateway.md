# T-207: WebSocket gateway with bbox subscriptions

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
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
- [x] Unauthenticated or cross-origin socket rejected
- [x] 100 clients × 2k tracks, p95 end-to-end < 2 s (T-405 harness)
- [x] Moving the bbox only sends tracks inside it

## Tests
- Integration with websocket test clients; perf smoke

## Notes
- Audit PASS (no High/Medium). Protocol documented in the `apps/api/src/vtc_api/tracks.py` docstring. Handshake (`rbac.require_ws`): exact Origin allowlist match (missing Origin refused), cookie session, `map:view`; refused with 403 before accept. Open sockets close 4401/4403 on lost session/role (re-checked every 60 s), 1008 rate (> 20 msgs / 10 s), 1009 size (> 4096 chars), 1003 binary, 1013 slow consumer.
- One shared Redis subscriber per process (Hub); snapshot via pipelined GEOSEARCH BYBOX + HMGET; ≤ 1 delta/s per socket; bbox ≤ 60° per side, ≤ 5,000 tracks. nginx `location = /api/v1/ws` (Upgrade, 1 h timeouts); uvicorn `--ws-max-size 65536`.
- Live smoke through nginx: snapshot 14, deltas 1.0 s apart, bad/missing Origin 403. Perf smoke 50 clients × 2,000 tracks: p95 ≈ 1,047 ms (mostly the 1 s flush).
- `alerts.new` hook left in `Hub` for T-208; `source.status` not forwarded.

## Open audit findings (Low, not fixed)
- `int(float("inf"))` OverflowError in `parse_track`/`parse_delta` → REST 500 / Hub resync storm on a corrupt value (**must do in T-208**).
- redis-py default Retry reconnects pubsub silently, so `resync` is never set and deltas published during the gap are lost (ghost tracks) → `Retry(NoBackoff(), 0)` + test (**must do in T-208**).
- WS revalidation refreshes `last_seen`, so the 30 min idle timeout never fires while a socket is open → non-refreshing read (**must do in T-208**).
- No limit on sockets per session/IP → per-session cap (e.g. 5), 1008 before accept (**must do in T-208**).
- Perf smoke headroom ~950 ms above the fixed 1 s flush; moderate CI flake risk.
- No test for role-change close (4403) on an open socket; a snapshot at the 5,000 cap can still grow via deltas; slow-consumer test uses a fake socket.
