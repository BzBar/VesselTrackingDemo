# T-108: Port ArcGIS probe/feature and source-test endpoints

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
| Depends on | [T-106](T-106-safe-fetch.md), [T-104](T-104-rbac.md) |
| Blocks | [T-407](T-407-internal-arcgis.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
Move ArcGIS and feed-test proxies to FastAPI without exposing upstream secrets to the browser.

## Context
- `server.ts` `/api/arcgis/probe` (~1033), `/api/arcgis/feature` (~1087), `/api/feeds/test` (~639)
- `vtc_domain.normalizers` (T-003)
- G5

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- **Must do first (from T-106 audit):** optional `ca_bundle` egress setting so safe_fetch can verify the internal CA
- `POST /gis/arcgis/probe`, `GET /gis/arcgis/feature` (GIS Admin); internal ArcGIS reachable via `INTERNAL_ALLOWLIST`; optional ArcGIS token stored server-side
- `POST /sources/{id}/test` uses credentials stored encrypted (`SECRETS_KEY`, Fernet)
- Record/feature count limits

**Out**
- Persisting layers (T-109)
- Continuous ingestion (Phase 2)

## Acceptance criteria
- [x] Browser never sends or receives upstream tokens
- [x] All outbound calls go through `safe_fetch`
- [x] Probe works against a recorded internal MapServer fixture

## Tests
- Integration with mocked upstreams

## Open audit findings (Low, not fixed)
- `ARCGIS_TOKENS` matched by host only (not port) → one host's token goes to every allowlisted port; key by `host:port` or document.
- `ARCGIS_TOKENS` keys differing only by case/trailing dot are merged silently (last wins) → reject duplicates after normalising.
- ArcGIS service/folder names with spaces/percent-escapes or nested folders are refused (strict raw-path pattern) → revisit in T-407 against the real internal server.
- Token sent as `X-Esri-Authorization`; the internal server may need `?token=` → verify in T-407.
- Source-test sample is NormalizedTrack (snake_case), not legacy camelCase → web adapts in T-110. Legacy MetOcean/radar detection not ported in source test.
- safe_fetch still tries only the first vetted address (T-106 Low).
- No write route for `data_sources.endpoint_url` yet → review its permission in T-109.
