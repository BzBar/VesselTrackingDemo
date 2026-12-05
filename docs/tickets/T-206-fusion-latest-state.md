# T-206: Track fusion, latest state and short trail

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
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
- [ ] 2k tracks at 1 Hz with fusion lag p95 < 300 ms on the reference host
- [ ] No duplicate assets for the same MMSI/ICAO24 across sources
- [ ] Restart restores latest positions

## Tests
- Unit (merge rules); integration (Redis + PG); load with T-202
