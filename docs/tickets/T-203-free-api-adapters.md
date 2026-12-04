# T-203: Free API adapters (OpenSky, ADS-B v2)

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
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
- [ ] Toggle on → tracks appear within one poll; off → stop
- [ ] 429 handled without a tight loop

## Tests
- Integration with mocked provider
