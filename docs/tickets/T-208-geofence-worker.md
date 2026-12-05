# T-208: Server-side geofence evaluation and alert lifecycle

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | L (≤ 2 days) |
| Status | done (audit PASS) |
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
- [x] Fixture scenarios from T-003 produce the same alerts end to end
- [x] Restart does not duplicate open alerts
- [x] Evaluation p95 < 5 s at 2k tracks

## Tests
- Integration scenarios using simulator tracks

## Notes
- Audit PASS after one fix round plus one extra fix approved by the user (alert semantics). T-207 must-dos done: OverflowError handling, Hub pubsub without silent retry (resync on Redis drop), WS revalidation does not refresh the idle timer, ≤ 5 sockets per session (per process).
- Evaluator in the worker: every 1 s off the event loop; STRtree prefilter on rule bboxes, then `vtc_domain.evaluate_geofences` (parity with the T-003 fixtures, also with a restart before every step). Presence in Redis per track (`geofence:presence:{track}`), loaded on restart from one snapshot of keys; presence saved only after alerts are stored.
- **Alert dedupe (user decision):** entry/exit and exclusion breach → one *open* alert per rule × track × in/out (`uq_alerts_dedupe_key_open WHERE status = 'open'`), so a new breach after an ack still alerts. Loiter and speed → one alert per stay in the zone (`rule:track:stay:{entered_at_ms}`, `uq_alerts_dedupe_key_stay`, any status); ack/resolve/restart silence the rest of that stay; leaving and re-entering starts a new stay.
- Each alert insert in its own SAVEPOINT; rows Postgres rejects are dropped after 5 tries; outages keep the queue. Redis channel `alerts.new` (§5.4), WS event `alert.new` (§6.2), forwarded only to sockets with `alerts:view`.
- API: `GET /api/v1/alerts` (filters, paging, viewer), `POST /alerts/{id}/ack|resolve` (Dispatcher+, audited, 200 idempotent / 409 invalid / 404). Migration 0005 adds `alerts.track_id`, `dedupe_key`, `resolved_by` (ON DELETE SET NULL). Perf: 2,000 tracks × 50 zones p95 ≈ 29 ms.

## Open audit findings (Low, not fixed)
- Stay keys are recognised by `:stay:` anywhere in the key → put the marker first (`stay:…`, `LIKE 'stay:%'`) and choose the insert by rule type. Not reachable today: fused identifiers match `[0-9a-z~._-]` (no `:`).
- No `alert.updated` event on ack/resolve (SPEC §6.2) → other screens don't update live (**T-306**).
- Cooldown is the engine's fixed 18 s, not configurable per rule (§6.4); a re-entering loiter track waits it out.
- by_type/by_group rules need `assets.asset_type`/`fleet_group`, which nothing fills yet.
- Socket cap is per process (multi-worker caveat documented). No single end-to-end test simulator → WS (paths tested separately).
- Dev DB leftover: one open alert from "Smoke T109 zone".
