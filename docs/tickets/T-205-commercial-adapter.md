# T-205: Commercial AIS/ADS-B adapter (first provider)

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E2 Enterprise integrations |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-201](T-201-worker-adapter-framework.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Base class and first implementation for a paid provider once chosen.

## Context
- SPEC §9.3 Q1 (provider TBD), §9.2 license risk

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do (from T-201 audit):** redact the decrypted secret value itself from any error text stored in `data_sources.last_error` or published on `source.status`
- **Must do (from T-203 audit):** close worker `safe_error` redaction leftovers before storing errors from authenticated feeds: escaped quotes, double URL-encoding, JSON arrays, `Token: a b`, `auth=`/`credentials=`/`pwd=`/`access-token X`; reuse the API's credential word list
- Generic commercial adapter base (auth, pagination/stream, bbox filter, quota tracking)
- First provider implementation

**Out**
- Contract negotiation

## Acceptance criteria
- [ ] Blocked until a provider is chosen: keep status `blocked` with a dated note
- [ ] With provider sandbox: tracks flow end to end

## Tests
- Contract tests against recorded provider fixtures
