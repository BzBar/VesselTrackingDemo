# T-206: Track fusion, latest state and short trail

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-201](T-201-worker-adapter-framework.md) |
| Blocks | [T-207](T-207-ws-gateway.md), [T-208](T-208-geofence-worker.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Merge sources into one live track per asset; keep only the latest state and a short trail.

## Context
- SPEC §5.1 data flow, §5.4 Redis keys, §6.1 `assets.last_*`, §6.3 fusion rule
- `vtc_worker.adapters.FUSION_TIER` (T-203): rank by tier first (free feeds `opensky`/`adsb_v2` = 1, below own/commercial), then `data_sources.priority` (higher wins)
- NFR-1, NFR-6

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do (from T-202 audit):** bound the worker queue by total tracks (not batches) so a stalled fusion stage can't hold GBs (2,000-track batch ≈ 2.7 MB)
- Fusion keyed by `domain:identifier`; priority own > commercial > free > sim; drop out-of-order
- `HSET track:{id}`, `GEOADD tracks:geo`, `trail:{id}` list trimmed to `TRAIL_MINUTES`
- Upsert `assets` registry; write `last_*` snapshot every N s; warm-start Redis from it
- Publish `tracks.delta`; mark stale tracks

**Out**
- Geofence evaluation (T-208)
- Any history storage

## Acceptance criteria
- [x] 2k tracks at 1 Hz with fusion lag p95 < 300 ms on the reference host
- [x] No duplicate assets for the same MMSI/ICAO24 across sources
- [x] Restart restores latest positions

## Tests
- Unit (merge rules); integration (Redis + PG); load with T-202

## Notes
- Audit PASS after one fix round plus one extra fix approved by the user (lone surrogates). Rules, ordering and the Redis/delta schema are documented in one place: the `apps/worker/src/vtc_worker/fusion.py` docstring.
- Order: own 3 > commercial 2 > free 1 > sim 0, then `data_sources.priority`; lower rank held off 60 s (`FUSION_HOLD_DOWN_S`); out-of-order dropped (2 s slack for higher rank); > 30 s future dropped; |lat| > 85.05112878 or bad lon dropped (`dropped_invalid`); control chars and lone surrogates stripped from text fields.
- One Lua call per tick (validates each entry before writing); stale after 180 s, removed after 900 s; `tracks.delta` `{ts, upserts, stale, removed}`, ≤ 500 items per list (split into more messages, nothing lost). Hash values are Lua `tostring` output — T-207 parses them as floats.
- Queue capped by total tracks (`worker_queue_max_tracks` = 20000); an oversize batch is rejected, not truncated.
- Assets snapshot every 15 s and on shutdown (newer `last_ts` wins), warm start from Redis then `assets`. Load: 2,000 tracks at 1 Hz → p50 ≈ 88 ms, p95 ≈ 106–146 ms. CI runs a loose check (30 ticks, p95 < 1 s); the strict < 300 ms check is `make test-load` (marker `load`, not in CI).

## Open audit findings (Low, not fixed)
- Snapshot retry counts the whole bulk: good rows in a failed bulk get +1 too, so a > 45 s DB outage drops the last snapshot rows of tracks that went silent (active tracks recover on their next report).
- `failures` map keeps entries for keys that expired while retrying (tiny, bounded).
- Reports older than `FUSION_EXPIRE_AFTER_S` are accepted, swept, then accepted again on every poll (upsert/removed churn) → drop `now - ts >= expire_after`.
- `self.lags` grows while the DB is down (cleared only after `load_sources()` succeeds) → clear before the `try`.
- Hold-down state is not restored after a worker restart.
- The Lua script builds key names itself → not Redis Cluster compatible (single Redis today).
- Dev DB leftover: 14 `assets` rows from the smoke run.
