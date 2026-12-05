# T-203: Free API adapters (OpenSky, ADS-B v2)

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-201](T-201-worker-adapter-framework.md), [T-106](T-106-safe-fetch.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Allow occasional display of free public feeds within their limits.

## Context
- `FREE_LIVE_API_PRESETS` in `thailandFleetSeed.ts`
- `vtc_domain.normalizers`

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do first (from T-201 audit):** extend worker `safe_error` redaction beyond URLs (`bearer|token|key|secret|password` patterns, `user:pass@` with raw `@`) before real upstream errors are stored
- `opensky` and `adsb_v2` adapters via `safe_fetch`; poll interval ≥ provider limit; 429 backoff
- Off by default; System Admin toggles; optional auto-off after N minutes
- Attribution exposed to the UI
- Lowest priority after own/commercial sources

**Out**
- Free AIS sources (demo AIS stays dev-only)

## Acceptance criteria
- [x] Toggle on → tracks appear within one poll; off → stop
- [x] 429 handled without a tight loop

## Tests
- Integration with mocked provider

## Notes
- Audit PASS after one fix round. Live smoke: OpenSky 2 polls → 90 tracks; adsb.lol 1 poll → 29 tracks; auto-off wrote `source.auto_off` audit rows (user_id NULL).
- Poll floors: OpenSky ≥ 10 s, adsb.lol ≥ 5 s (default 60 s), enforced by the API (`POLL_FLOOR_S`, 422) and the worker. 429/503 honour Retry-After (≤ 3600 s) plus supervisor backoff. Auto-off deadline and next poll persisted in Redis (epoch, survives restarts/edits).
- Free feeds are fusion tier 1 (lowest) via `FUSION_TIER`; attribution served by the API (`SourceOut.attribution`) and shown in the sources list.
- Local `infra/compose/.env` `EGRESS_ALLOWLIST` overrides the dev default — it must include `opensky-network.org,api.adsb.lol` (added on the dev machine).

## Open audit findings (Low, not fixed)
- Redaction leftovers: escaped quotes inside values, double-encoded `%253D`, later items of JSON arrays, `Token: abc def`, and `auth=`/`credentials=`/`pwd=`/`access-token X` → unquote twice, allow `\\.` in quotes, reuse the API's CREDENTIAL word list (**must do in T-205**).
- `auto_off_minutes` has no upper bound (huge/Infinity overflows `exat`) → `le=1440`.
- A source disabled while no worker runs keeps a stale `off_at` for ≤ 1 h; re-enabling in that window switches it off at once.
- No per-provider quota guard: two OpenSky sources double usage; adsb.lol 500/day runs out in ~8 h at 60 s → one enabled source per free kind or a default auto-off.
- adsb_v2 normaliser keeps a hard-coded Thailand box → bbox outside Thailand yields empty "healthy" polls.
- Retry-After HTTP-date form ignored (shortcut). A source that auto-offs before the next reconcile never gets `last_ok_at`.
