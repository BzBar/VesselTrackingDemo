# T-407: Internal ArcGIS MapServer basemap and layers

| Field | Value |
|---|---|
| Track | enterprise |
| Phase | E1 Environment |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-304](T-304-web-basemap-config.md), [T-108](T-108-arcgis-feed-proxy.md), [T-408](T-408-enterprise-test-env.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Use the organisation's internal ArcGIS MapServer as the basemap and layer source in enterprise_test/production.

## Context
- SPEC §5.6, §9.3 Q3 (URL, auth, spatial reference)
- `/basemaps` (T-304), ArcGIS proxy (T-108), `INTERNAL_ALLOWLIST` (T-106)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Register the internal MapServer as default basemap for enterprise profiles
- Support its auth (ArcGIS token or Windows auth) via api proxy when the browser cannot call it directly; handle CORS
- Verify spatial reference (3857 vs 4326/32647) and tile scheme; reproject or use `export` if not 3857
- Attribution and fallback message when unreachable

**Out**
- Changes to the core basemap feature

## Acceptance criteria
- [ ] Map renders from the internal MapServer at all zoom levels used, via VPN
- [ ] No public tile requests in enterprise profiles

## Tests
- Manual on enterprise_test; recorded-response integration test for the proxy
