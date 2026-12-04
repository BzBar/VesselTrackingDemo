# Tickets: Vessel Tracking Console Enterprise

Source: [SPEC.md](../../SPEC.md) §8. Size: S ≤ 0.5d, M ≤ 1d, L ≤ 2d. Status lives in each ticket.

## Phase C0 Foundation

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-001](T-001-repo-hygiene.md) | Repo hygiene and working prod start | core | S | - | main | no |
| [T-002](T-002-monorepo-scaffold.md) | Polyglot monorepo scaffold and shared tooling | core | M | T-001 | coding-agent | no |
| [T-003](T-003-domain-python-fixtures.md) | Port domain logic to Python with shared fixtures | core | L | T-002 | coding-agent | no |
| [T-004](T-004-web-app-move.md) | Move SPA into apps/web, self-host fonts, env config | core | M | T-003 | coding-agent | no |
| [T-005](T-005-ci-pipeline.md) | CI pipeline | core | S | T-002 | main | no |
| [T-006](T-006-docker-compose.md) | Docker Compose for the on-prem stack | core | M | T-002 | coding-agent | no |
| [T-007](T-007-env-profiles-branching.md) | Environment profiles and branch strategy | core | M | T-006, T-005, T-101 | coding-agent | yes |

## Phase C1 Backend core

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-101](T-101-fastapi-skeleton.md) | FastAPI skeleton with hardening | core | M | T-006 | coding-agent | yes |
| [T-102](T-102-db-schema-migrations.md) | Database schema and Alembic migrations | core | L | T-101 | coding-agent | yes |
| [T-103](T-103-local-auth.md) | Local authentication with sessions and AuthProvider abstraction | core | L | T-102 | coding-agent | yes |
| [T-104](T-104-rbac.md) | RBAC dependencies, permission matrix, user management | core | M | T-103 | coding-agent | yes |
| [T-105](T-105-audit-log.md) | Audit log for all mutations | core | S | T-104 | coding-agent | yes |
| [T-106](T-106-safe-fetch.md) | SSRF-safe outbound client with egress and internal allowlists | core | M | T-101 | coding-agent | yes |
| [T-107](T-107-weather-proxies.md) | Port weather proxies with shared cache | core | M | T-106 | coding-agent | yes |
| [T-108](T-108-arcgis-feed-proxy.md) | Port ArcGIS probe/feature and source-test endpoints | core | M | T-106, T-104 | coding-agent | yes |
| [T-109](T-109-config-crud.md) | CRUD APIs: geofences, bookmarks, GIS layers, basemaps, sources | core | L | T-104 | coding-agent | yes |
| [T-110](T-110-web-auth-client.md) | Web: login, generated API client, role-aware UI | core | M | T-103, T-004 | coding-agent | yes |

## Phase C2 Frontend refactor

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-301](T-301-web-state-split-app.md) | Web state stores and split App.tsx | core | L | T-110 | coding-agent | no |
| [T-302](T-302-web-split-map-viewport.md) | Split ThailandMapViewport into Leaflet layer modules | core | L | T-301 | coding-agent | no |
| [T-303](T-303-web-split-operations-drawer.md) | Split OperationsDrawer into feature tabs wired to the API | core | L | T-301 | coding-agent | no |
| [T-304](T-304-web-basemap-config.md) | Configurable basemaps (OSM/CARTO in development) | core | M | T-302, T-109 | coding-agent | no |

## Phase C3 Live data & alerts

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-201](T-201-worker-adapter-framework.md) | Worker adapter framework | core | M | T-102 | coding-agent | yes |
| [T-202](T-202-simulator-adapter.md) | Simulator adapter for dev/test | core | S | T-201 | coding-agent | no |
| [T-203](T-203-free-api-adapters.md) | Free API adapters (OpenSky, ADS-B v2) | core | M | T-201, T-106 | coding-agent | yes |
| [T-206](T-206-fusion-latest-state.md) | Track fusion, latest state and short trail | core | M | T-201 | coding-agent | yes |
| [T-207](T-207-ws-gateway.md) | WebSocket gateway with bbox subscriptions | core | M | T-206, T-103 | coding-agent | yes |
| [T-208](T-208-geofence-worker.md) | Server-side geofence evaluation and alert lifecycle | core | L | T-206, T-109 | coding-agent | yes |
| [T-305](T-305-web-leaflet-performance.md) | Leaflet performance for 2k tracks | core | M | T-302 | coding-agent | no |
| [T-306](T-306-web-live-data.md) | Web: live tracks over WebSocket and server alerts | core | M | T-207, T-208, T-301 | coding-agent | no |
| [T-307](T-307-web-i18n-a11y.md) | i18n TH/EN and accessibility | core | M | T-303 | coding-agent | no |
| [T-308](T-308-e2e-smoke.md) | Playwright E2E smoke suite | core | M | T-306 | coding-agent | no |

## Phase E1 Environment

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-407](T-407-internal-arcgis.md) | Internal ArcGIS MapServer basemap and layers | enterprise | M | T-304, T-108, T-408 | coding-agent | yes |
| [T-408](T-408-enterprise-test-env.md) | Enterprise test environment and promotion pipeline | enterprise | M | T-007 | main | yes |

## Phase E2 Enterprise integrations

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-204](T-204-receiver-adapters.md) | Own receiver adapters (AIS NMEA, ADS-B SBS) | enterprise | L | T-201 | coding-agent | yes |
| [T-205](T-205-commercial-adapter.md) | Commercial AIS/ADS-B adapter (first provider) | enterprise | M | T-201 | coding-agent | yes |
| [T-401](T-401-entra-id-oidc.md) | Azure AD (Entra ID) OIDC provider | enterprise | M | T-103 | coding-agent | yes |
| [T-403](T-403-alert-notifications.md) | Alert notifications | enterprise | M | T-208 | coding-agent | yes |

## Phase E3 Go-live readiness

| ID | Title | Track | Size | Depends on | Agent | Audit |
|---|---|---|---|---|---|---|
| [T-402](T-402-observability.md) | Observability stack | enterprise | M | T-101 | coding-agent | no |
| [T-404](T-404-ops-runbooks.md) | Backup/restore and network access runbooks | enterprise | M | T-006 | main | no |
| [T-405](T-405-load-test.md) | Load test against NFRs | enterprise | M | T-306 | coding-agent | no |
| [T-406](T-406-security-review.md) | Security review and fixes | enterprise | L | T-109, T-208 | coding-agent | yes |

## Dependency graph

```mermaid
graph LR
  T001[T-001] --> T002[T-002]
  T002[T-002] --> T003[T-003]
  T003[T-003] --> T004[T-004]
  T002[T-002] --> T005[T-005]
  T002[T-002] --> T006[T-006]
  T006[T-006] --> T007[T-007]
  T005[T-005] --> T007[T-007]
  T101[T-101] --> T007[T-007]
  T006[T-006] --> T101[T-101]
  T101[T-101] --> T102[T-102]
  T102[T-102] --> T103[T-103]
  T103[T-103] --> T104[T-104]
  T104[T-104] --> T105[T-105]
  T101[T-101] --> T106[T-106]
  T106[T-106] --> T107[T-107]
  T106[T-106] --> T108[T-108]
  T104[T-104] --> T108[T-108]
  T104[T-104] --> T109[T-109]
  T103[T-103] --> T110[T-110]
  T004[T-004] --> T110[T-110]
  T110[T-110] --> T301[T-301]
  T301[T-301] --> T302[T-302]
  T301[T-301] --> T303[T-303]
  T302[T-302] --> T304[T-304]
  T109[T-109] --> T304[T-304]
  T102[T-102] --> T201[T-201]
  T201[T-201] --> T202[T-202]
  T201[T-201] --> T203[T-203]
  T106[T-106] --> T203[T-203]
  T201[T-201] --> T206[T-206]
  T206[T-206] --> T207[T-207]
  T103[T-103] --> T207[T-207]
  T206[T-206] --> T208[T-208]
  T109[T-109] --> T208[T-208]
  T302[T-302] --> T305[T-305]
  T207[T-207] --> T306[T-306]
  T208[T-208] --> T306[T-306]
  T301[T-301] --> T306[T-306]
  T303[T-303] --> T307[T-307]
  T306[T-306] --> T308[T-308]
  T304[T-304] --> T407[T-407]
  T108[T-108] --> T407[T-407]
  T408[T-408] --> T407[T-407]
  T007[T-007] --> T408[T-408]
  T201[T-201] --> T204[T-204]
  T201[T-201] --> T205[T-205]
  T103[T-103] --> T401[T-401]
  T208[T-208] --> T403[T-403]
  T101[T-101] --> T402[T-402]
  T006[T-006] --> T404[T-404]
  T306[T-306] --> T405[T-405]
  T109[T-109] --> T406[T-406]
  T208[T-208] --> T406[T-406]
```

## Execution order (1 dev + AI agents)

One codebase, environment profiles (SPEC §5.10). Finish the **Core track** on the `development` profile with open source/free data first; then the **Enterprise track** plugs organisation adapters into the same core. Work one ticket at a time; `coding-agent` tickets with Audit = yes go through `audit-agent` (max one fix round, per CLAUDE.md).

### Core track

1. [T-001](T-001-repo-hygiene.md) Repo hygiene and working prod start (S, main)
2. [T-002](T-002-monorepo-scaffold.md) Polyglot monorepo scaffold and shared tooling (M, coding-agent)
3. [T-005](T-005-ci-pipeline.md) CI pipeline (S, main)
4. [T-003](T-003-domain-python-fixtures.md) Port domain logic to Python with shared fixtures (L, coding-agent)
5. [T-004](T-004-web-app-move.md) Move SPA into apps/web, self-host fonts, env config (M, coding-agent)
6. [T-006](T-006-docker-compose.md) Docker Compose for the on-prem stack (M, coding-agent)
7. [T-101](T-101-fastapi-skeleton.md) FastAPI skeleton with hardening (M, coding-agent, audit)
8. [T-007](T-007-env-profiles-branching.md) Environment profiles and branch strategy (M, coding-agent, audit)
9. [T-102](T-102-db-schema-migrations.md) Database schema and Alembic migrations (L, coding-agent, audit)
10. [T-103](T-103-local-auth.md) Local authentication with sessions and AuthProvider abstraction (L, coding-agent, audit)
11. [T-104](T-104-rbac.md) RBAC dependencies, permission matrix, user management (M, coding-agent, audit)
12. [T-105](T-105-audit-log.md) Audit log for all mutations (S, coding-agent, audit)
13. [T-106](T-106-safe-fetch.md) SSRF-safe outbound client with egress and internal allowlists (M, coding-agent, audit)
14. [T-107](T-107-weather-proxies.md) Port weather proxies with shared cache (M, coding-agent, audit)
15. [T-108](T-108-arcgis-feed-proxy.md) Port ArcGIS probe/feature and source-test endpoints (M, coding-agent, audit)
16. [T-109](T-109-config-crud.md) CRUD APIs: geofences, bookmarks, GIS layers, basemaps, sources (L, coding-agent, audit)
17. [T-110](T-110-web-auth-client.md) Web: login, generated API client, role-aware UI (M, coding-agent, audit)
18. [T-301](T-301-web-state-split-app.md) Web state stores and split App.tsx (L, coding-agent)
19. [T-302](T-302-web-split-map-viewport.md) Split ThailandMapViewport into Leaflet layer modules (L, coding-agent)
20. [T-303](T-303-web-split-operations-drawer.md) Split OperationsDrawer into feature tabs wired to the API (L, coding-agent)
21. [T-304](T-304-web-basemap-config.md) Configurable basemaps (OSM/CARTO in development) (M, coding-agent)
22. [T-201](T-201-worker-adapter-framework.md) Worker adapter framework (M, coding-agent, audit)
23. [T-202](T-202-simulator-adapter.md) Simulator adapter for dev/test (S, coding-agent)
24. [T-203](T-203-free-api-adapters.md) Free API adapters (OpenSky, ADS-B v2) (M, coding-agent, audit)
25. [T-206](T-206-fusion-latest-state.md) Track fusion, latest state and short trail (M, coding-agent, audit)
26. [T-207](T-207-ws-gateway.md) WebSocket gateway with bbox subscriptions (M, coding-agent, audit)
27. [T-208](T-208-geofence-worker.md) Server-side geofence evaluation and alert lifecycle (L, coding-agent, audit)
28. [T-306](T-306-web-live-data.md) Web: live tracks over WebSocket and server alerts (M, coding-agent)
29. [T-305](T-305-web-leaflet-performance.md) Leaflet performance for 2k tracks (M, coding-agent)
30. [T-307](T-307-web-i18n-a11y.md) i18n TH/EN and accessibility (M, coding-agent)
31. [T-308](T-308-e2e-smoke.md) Playwright E2E smoke suite (M, coding-agent)

**→ Core done:** full demo on the `development` profile.

### Enterprise track

32. [T-408](T-408-enterprise-test-env.md) Enterprise test environment and promotion pipeline (M, main, audit)
33. [T-407](T-407-internal-arcgis.md) Internal ArcGIS MapServer basemap and layers (M, coding-agent, audit)
34. [T-204](T-204-receiver-adapters.md) Own receiver adapters (AIS NMEA, ADS-B SBS) (L, coding-agent, audit)
35. [T-205](T-205-commercial-adapter.md) Commercial AIS/ADS-B adapter (first provider) (M, coding-agent, audit)
36. [T-401](T-401-entra-id-oidc.md) Azure AD (Entra ID) OIDC provider (M, coding-agent, audit)
37. [T-403](T-403-alert-notifications.md) Alert notifications (M, coding-agent, audit)
38. [T-402](T-402-observability.md) Observability stack (M, coding-agent)
39. [T-404](T-404-ops-runbooks.md) Backup/restore and network access runbooks (M, main)
40. [T-405](T-405-load-test.md) Load test against NFRs (M, coding-agent)
41. [T-406](T-406-security-review.md) Security review and fixes (L, coding-agent, audit)

**→ Go-live candidate:** promote the same image to `main`.
