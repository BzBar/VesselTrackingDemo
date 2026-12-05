# T-306: Web: live tracks over WebSocket and server alerts

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-207](T-207-ws-gateway.md), [T-208](T-208-geofence-worker.md), [T-301](T-301-web-state-split-app.md) |
| Blocks | [T-308](T-308-e2e-smoke.md), [T-405](T-405-load-test.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Show real data from the backend and delete the client simulation and client geofence loop.

## Context
- `App.tsx:320` sim tick and client `evaluateGeofences` call
- WS events (SPEC §6.2)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do (from T-208 audit):** publish `alert.updated` after ack/resolve commit (Redis + WS) and apply it in the web alert list so other screens update live
- WS client with reconnect and bbox subscribe on map move
- Alerts list/ack/resolve from the API + `alert.*` events
- Staleness and source badges on tracks
- Remove client simulation and `geofenceEngine.ts` from web

**Out**
- Notifications (T-403)

## Acceptance criteria
- [x] Two browsers see the same tracks and alerts
- [x] Reconnect restores the subscription after an API restart

## Tests
- Component tests for the WS store; manual

## Notes
- Audit PASS after one fix round. Server publishes `alerts.updated` after the ack/resolve commit (only on a real status change; a Redis error is logged and the request still succeeds); the Hub forwards it as WS `alert.updated` to sockets with `alerts:view`.
- Web: `features/tracks/live.ts` (`connectLive`, `<LiveFeed/>` in `MapViewport`) subscribes with the map bbox (debounced, clamped to 60°), applies snapshot/delta/removed/stale into the tracks store (roster isolated from ticks), reconnects with backoff + jitter, 4401 → sign out, 4403 → recheck `me`; after 2 refused handshakes it rechecks `/me`. Epoch guard drops messages after sign-out.
- Alerts from `GET /alerts` (refetched on each connection's first snapshot and every 60 s) merged with `alert.new`/`alert.updated` without moving the lifecycle backwards; ack/resolve optimistic with rollback; buttons need `alerts:handle`. "Acknowledge All" removed (no bulk endpoint).
- Removed: client simulation, `geofenceEngine.ts`, client alert store, Pause/speed buttons, `GET /api/v1/feeds/demo-ais`. `geofence_scenarios.json` and `simulation.json` are frozen fixtures (no longer generated).
- Live smoke through nginx: snapshot 14 tracks + deltas; exclusion zone → `alert.new`; ack → `alert.updated`; fresh subscribe after a fastapi restart.

## Open audit findings (Low, not fixed)
- Antimeridian: the bbox clamp cuts at 180°, so tracks across the line are missed (irrelevant for the Gulf of Thailand).
- `GET /alerts` counts and sorts the whole table on every call (fine with the 1-year purge).
- Fleet-group filter and vessel colours are empty for live tracks (nothing fills type/group yet); trails show only positions seen since the browser subscribed; the source-sample "N tracks" count in Manage APIs no longer affects the map.
- Reconnect after an API restart is unit-tested only; no browser run or screenshot yet.
