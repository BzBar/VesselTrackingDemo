# T-108: Port ArcGIS probe/feature and source-test endpoints

| Field | Value |
|---|---|
| Track | core |
| Phase | C1 Backend core |
| Size | M (≤ 1 day) |
| Status | todo |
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
- [ ] Browser never sends or receives upstream tokens
- [ ] All outbound calls go through `safe_fetch`
- [ ] Probe works against a recorded internal MapServer fixture

## Tests
- Integration with mocked upstreams
