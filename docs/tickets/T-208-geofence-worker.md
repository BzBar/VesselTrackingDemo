# T-208: Server-side geofence evaluation and alert lifecycle

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | L (≤ 2 days) |
| Status | todo |
| Depends on | [T-206](T-206-fusion-latest-state.md), [T-109](T-109-config-crud.md) |
| Blocks | [T-306](T-306-web-live-data.md), [T-403](T-403-alert-notifications.md), [T-406](T-406-security-review.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Make alerts authoritative and continuous, independent of open browsers.

## Context
- `vtc_domain.geofence` (T-003)
- SPEC §6.4, FR-4, FR-5
- G9

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do first (from T-207 audit), in `apps/api/src/vtc_api/tracks.py` / `auth.py`:** catch `OverflowError` in `parse_track`/`parse_delta`; create the Hub pubsub client without silent retry (`Retry(NoBackoff(), 0)`) so a Redis drop triggers resync, with a test; WS session revalidation must not refresh the idle timer (`refresh=False`); cap sockets per session (e.g. 5, refuse with 1008 before accept)
- Evaluator in the worker consuming fused deltas; Shapely prepared geometries + STRtree prefilter
- Presence state in Redis; reload rules on `config.changed`
- Write `alerts`; publish `alert.new`; dedupe/cooldown per rule
- `GET /alerts`, `POST /alerts/{id}/ack`, `POST /alerts/{id}/resolve` (Dispatcher+), audited

**Out**
- Notifications (T-403)

## Acceptance criteria
- [ ] Fixture scenarios from T-003 produce the same alerts end to end
- [ ] Restart does not duplicate open alerts
- [ ] Evaluation p95 < 5 s at 2k tracks

## Tests
- Integration scenarios using simulator tracks
