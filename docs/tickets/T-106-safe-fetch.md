# T-106: SSRF-safe outbound client with egress and internal allowlists

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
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
- [x] ≥ 25 hostile URL cases blocked (table-driven)
- [x] Allowed internet host passes; listed internal host passes; unlisted private host blocked
- [x] Redirect to a private IP blocked

## Tests
- Unit with mocked DNS; integration with a local redirecting server

## Open audit findings (Low, not fixed per one-fix-round rule)
- Proxy path (`HTTPS_PROXY`) re-resolves DNS; a local DNS failure skips the IP check → the enterprise proxy must deny private ranges; README wording ("proxy does the IP pinning") to be corrected; avoid `*.suffix` entries whose DNS the vendor does not control.
- `trust_env=False` disables `SSL_CERT_FILE`/`SSL_CERT_DIR` and there is no CA option → add optional `ca_bundle` setting (**needed by T-108** for the internal ArcGIS CA / TLS-inspecting proxy).
- `deflate` accepts only zlib-wrapped bodies (raw deflate → `upstream_error`) → retry with `-zlib.MAX_WBITS`.
- Truncated gzip (missing trailer) and multi-member gzip are returned without error → raise UPSTREAM_ERROR when `not decoder.eof or decoder.unused_data`.
- Unreachable flush branch at safe_fetch.py:306; no real TLS-handshake or real-proxy test.
- `EgressSettings` not validated at API startup; compose sends empty `EGRESS_ALLOWLIST` (fail-closed) until T-107 sets dev defaults.
