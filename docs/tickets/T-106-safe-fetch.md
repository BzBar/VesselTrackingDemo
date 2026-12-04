# T-106: SSRF-safe outbound client with egress and internal allowlists

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-101](T-101-fastapi-skeleton.md) |
| Blocks | [T-107](T-107-weather-proxies.md), [T-108](T-108-arcgis-feed-proxy.md), [T-203](T-203-free-api-adapters.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
One hardened HTTP client for every server-side outbound call.

## Context
- `isAllowedExternalUrl` in `server.ts:202` (string-only checks, G3)
- SPEC §5.3 safe_fetch, §5.8 outbound

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `safe_fetch` on httpx: http/https only; resolve DNS and reject private/loopback/link-local/ULA/CGNAT/multicast/metadata (IPv4 + IPv6, IPv4-mapped, decimal/octal forms) via `ipaddress`; connect to the vetted IP (anti-rebinding, keep SNI/Host); redirects ≤ 3 re-validated; timeouts; max response bytes
- `EGRESS_ALLOWLIST` (internet hosts) and `INTERNAL_ALLOWLIST` (explicit internal host:port for ArcGIS/receivers)
- Optional `HTTPS_PROXY`
- Typed error codes

**Out**
- Call sites (T-107, T-108, T-203)

## Acceptance criteria
- [ ] ≥ 25 hostile URL cases blocked (table-driven)
- [ ] Allowed internet host passes; listed internal host passes; unlisted private host blocked
- [ ] Redirect to a private IP blocked

## Tests
- Unit with mocked DNS; integration with a local redirecting server
