# T-306: Web: live tracks over WebSocket and server alerts

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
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
- [ ] Two browsers see the same tracks and alerts
- [ ] Reconnect restores the subscription after an API restart

## Tests
- Component tests for the WS store; manual
