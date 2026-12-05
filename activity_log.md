# Activity Log — Vessel Tracking Console (enterprise refactor)

Snapshot of progress, decisions and open items. Plan: [SPEC.md](SPEC.md). Tickets and execution order: [docs/tickets/README.md](docs/tickets/README.md).

_Last updated: 2026-12-05, after T-402 (`e32d678`) on branch `develop`, pushed to `origin` (github.com/BzBar/VesselTrackingDemo). **Core track complete (C0–C3).** Enterprise track in progress: T-204 and T-402 done; T-408/T-407 wait for on-prem infra, T-205/T-401/T-403 wait for user decisions._

## 1. Status at a glance

| Track | Phase | Tickets | Status |
|---|---|---|---|
| Core | C0 Foundation | T-001 – T-007 | ✅ Done |
| Core | C1 Backend core | T-101 – T-110 | ✅ Done (10/10) |
| Core | C2 Map/UI | T-301 – T-304 | ✅ Done (4/4) |
| Core | C3 Live data | T-201 – T-208, T-305 – T-308 | ✅ Done (10/10; T-204/T-205 moved to Enterprise) |
| Enterprise | E1 Environment | T-407, T-408 | Blocked: on-prem host, internal DNS/CA, VPN subnet, image registry |
| Enterprise | E2 Integrations | T-204, T-205, T-401, T-403 | T-204 ✅; T-205 (provider + key), T-401 (Entra tenant), T-403 (channels) wait for the user |
| Enterprise | E3 Go-live | T-402, T-404 – T-406 | T-402 ✅; T-404, T-405 next |

Quality gate at the last commit: `make lint typecheck test` is green.
- pytest: 887 passed, 2 deselected (`load` marker; run with `make test-load`), including testcontainers PostGIS and Redis integration tests
- Vitest: 262 passed
- E2E (`make e2e`, Playwright against the dev stack): 14/14 locally, 4 runs in a row; CI job added but not yet observed on GitHub
- Coverage: 92% overall; per-package gates met (`vtc_domain` ≥ 90%, `vtc_api` ≥ 70%, `vtc_worker` ≥ 80%)
- mypy --strict, ruff, ESLint, Prettier and tsc are clean

## 2. Completed tickets

| Ticket | Commit | Summary | Audit |
|---|---|---|---|
| T-001 Repo hygiene | `03dd70c` | Renamed package; removed the AI Studio leftovers (`@google/genai`, `.aistudio`, `bun.lock`); new README and .env.example | n/a |
| T-002 Monorepo scaffold | `2791538` | pnpm + uv workspaces, Makefile, ESLint/Prettier/ruff/mypy, pre-commit | n/a |
| T-005 CI | `82abc4c` | GitHub Actions: python and web jobs, coverage gates | n/a |
| T-003 Domain port | `a266c9f` | `vtc_domain`: spatial math, geofence engine, normalizers; shared JSON fixtures (Python = TS within 1e-9) | n/a |
| T-004 Web move | `89c07ae` | SPA moved to `apps/web`; fonts self-hosted; legacy server is API-only | n/a |
| T-006 Compose stack | `3bb97fd`, `41ba47c` | nginx TLS proxy (CIDR/host allowlist), web, legacy api, fastapi, PostGIS 16-3.5, Redis AOF; verified live | n/a |
| T-101 FastAPI skeleton | `536cd68` | Settings, security headers/CSP, body limit, request id, `/healthz`, `/readyz` | PASS after 1 fix |
| T-007 Profiles | `5c14b61` | `APP_PROFILE` + startup guards; `/api/v1/config/public`; dev/enterprise compose overlays; branch strategy | PASS after 1 fix |
| T-102 DB schema | `938862f` | 13 tables + Alembic; append-only `audit_log` triggers; `purge_expired_alerts()`; dev seed | PASS after 1 fix |
| T-103 Local auth | `9535f26` | argon2id; Redis sessions (256-bit, rotated, idle/absolute timeouts); CSRF; atomic lockout; `vtc-admin` CLI | PASS after 1 fix |
| T-104 RBAC | `33cbcec` | 10 permissions × 4 roles; deny-by-default routes + CSRF middleware; roles read from DB per request; users API | PASS after 1 fix |
| T-105 Audit log | `57fe9cd` | Same-transaction audit rows; `vtc_app` runtime DB role (no UPDATE/DELETE on audit); PDPA erase; audit viewer + safe CSV | PASS after 1 fix |
| T-106 safe_fetch | `c0bd6bb` | SSRF-safe outbound client: vetted-IP connect, redirect re-checks, size and decompression caps, egress/internal allowlists | PASS after 1 fix |
| T-107 Weather proxies | `7d4ca18` | `/api/v1/weather/{wind,marine,radar}`; Redis cache + single-flight; validated upstream; legacy fallbacks | PASS |
| T-108 ArcGIS/feed proxy | `d924a62` | `CA_BUNDLE`; ArcGIS probe/feature (strict raw-path check, server-side tokens, 2 MiB / 200k-position caps); `POST /sources/{id}/test` (https-only secrets, audited) | PASS after 1 fix |
| T-109 Config CRUD | `713c73d` | Geofences (+ shapefile import with CPU/zip caps), bookmarks (personal/shared), GIS layers + bbox, basemaps (default per theme), sources CRUD (write-only secrets); all audited + `config.changed` | PASS after 1 fix |
| T-110 Web auth client | `9497ddf` | Login page, typed OpenAPI client (CSRF, 401→login), permission-gated tabs, Users screen; web calls moved to `/api/v1`; **legacy server removed** | PASS after 1 fix |
| T-301 Web state split | `b4cf3df` | Zustand stores + `features/*`; App.tsx 39 lines; track ticks don't re-render panels; sign-out resets all client state (session epoch) | PASS after 1 fix |
| T-302 Map viewport split | `cac3b76` | 1.9k-LOC map → `map/{layers,tools,controls}`; imperative Leaflet updates; cleanup tested | PASS |
| T-303 Drawer + server data | `366325c` | Drawer tabs as features; geofences, GIS layers, bookmarks, sources persisted via API (optimistic + rollback); FeatureServer snapshots visible to all map users | PASS after 1 fix |
| T-304 Basemap config | `426b51b` | Basemaps from `/basemaps` (XYZ + ArcGIS tiles/export), per-theme defaults with "any" fallback, per-user choice, GIS-tab admin; dev seed via migration 0004 | PASS after 1 fix |
| T-201 Worker framework | `6ded78f` | Supervised adapter per source (backoff 1→60 s, crash isolation); reconcile on start / `config.changed` / every 30 s; drop-oldest queue; health → `data_sources` + `source.status`; daily alert purge (Redis single-run guard); graceful SIGTERM | PASS |
| T-202 Simulator adapter | `f821cc2` | Seed fleet (parity with web sim within 1e-6) or 2,000 synthetic tracks at 1 Hz (~5–18 ms/tick); `FEATURE_SIMULATOR` only; worker gets a minimal env (no session/OIDC/ArcGIS secrets) | PASS |
| T-203 Free feeds | `3ec7010` | OpenSky + adsb.lol via `safe_fetch`; poll floors (API 422 + worker); Retry-After; off by default; auto-off persisted in Redis and audited; lowest fusion tier; attribution in UI; stronger error redaction. Live smoke: 90 + 29 tracks | PASS after 1 fix |
| T-206 Fusion | `f25a8e9` | One live track per asset: tier (own > commercial > free > sim) then priority, 60 s hold-down, out-of-order/future/invalid drops; one Lua call per tick (hash, geo, trail, TTLs); `tracks.delta`; assets snapshot + warm start. 2k tracks p95 ≈ 110–150 ms | PASS after 1 fix + 1 extra (user-approved) |
| T-207 Live tracks API | `82c51a9` | `/api/v1/ws` (Origin + session + `map:view` before accept; rate/size/slow-consumer limits), one Redis subscriber per process, bbox snapshot + ≤ 1 delta/s; `GET /tracks`, `/tracks/{id}`; nginx WS location | PASS |
| T-208 Geofence alerts | `922ce34` | Worker evaluates geofences every 1 s (parity with T-003 fixtures); alerts once (open-dedupe for entry/exit/breach, one per stay for loiter/speed); `alert.new` over WS; alerts list/ack/resolve API (Dispatcher+, audited); migration 0005; T-207 follow-ups | PASS after 1 fix + 1 extra (user-approved) |
| T-306 Web live data | `1b1494d` | WS client (bbox subscribe, reconnect, sign-out on 4401); alerts from API + live `alert.new`/`alert.updated`; stale/source badges; client simulation, client geofence engine and demo-ais removed | PASS after 1 fix |
| T-305 Canvas tracks | `7d2a0a7` | Tracks and trails drawn on canvas (one draw per frame, grid hit-test); dev bench page; headless M2 29–38 → 60 fps (MD laptop not measured yet) | n/a (visual) |
| T-307 i18n + a11y | `2c90b62` | Thai/English (i18next, typed keys, per-user `users.locale`, migration 0006); no-literal-string lint; dialog/dropdown keyboard, labels, focus, AA contrast; Playwright + axe | PASS |
| T-308 E2E smoke | `afacc83` | 12 critical-path Playwright tests + CI `e2e` job against compose (masked generated secrets) | PASS |
| T-204 Receiver adapters | `c124c18` | `ais_nmea` (TCP/UDP: checksum, multipart, pyais types 1/2/3/5/18/19/24, MMSI check) and `adsb_sbs` (SBS-1 TCP, merge per ICAO24); hosts vetted by new `safe_fetch.vet_internal` against `INTERNAL_ALLOWLIST`, connect to the vetted IP; internal reconnect with backoff; bounded buffers; rate stats. Golden + TCP replay tests | PASS after 1 fix |
| T-402 Observability | `e32d678` | Prometheus `/metrics` (api, 404 through proxy; worker :9464); ingest/fusion lag/WS/geofence/upstream-error metrics; opt-in OTel tracing (query stripped, no propagation); `make up-obs` profile: OTel collector, Prometheus + alert rules (promtool tests), Grafana dashboard, Loki, Tempo, Alloy. Verified live, incl. `SourceStopped` alert | PASS after 1 fix |

## 3. Decisions made (by the user)

| # | Decision | Where recorded |
|---|---|---|
| 1 | Under 2k tracks, about 100 accounts. Leaflet in development; the internal ArcGIS REST MapServer is the production basemap | SPEC §1, §9 |
| 2 | Greenfield monorepo: Python FastAPI server, React/TS UI. Measure and coordinate tools stay in the browser | SPEC §5 |
| 3 | No history/replay: keep only the latest position. Replay is a separate app | SPEC §6 (no positions table) |
| 4 | Deployment: internal domain, VPN-only (MD laptop). The server may reach the internet through an allowlist | SPEC §5.8 |
| 5 | One codebase + profiles. Branches `develop` → `enterprise_test` → `main` are for promotion only. Core track first on free data | SPEC §5.10, D11/D12; docs/branching.md |
| 6 | Docker runtime: Rancher Desktop (free for commercial use), not OrbStack or Docker Desktop | dev machine |
| 7 | Audit log: **nobody can delete or edit audit rows, not even System Admin**. Rows hold `user_id` only. PDPA erasure pseudonymises the `users` row. IPs are truncated | T-105 Decisions |
| 8 | Alerts: resolved alerts are purged after 1 year. Open and acknowledged alerts are kept until resolved | T-102, T-105; daily job in T-201 |
| 9 | Model choice: sub-agents run on Opus to speed up the work (overrides the Sonnet default) | this session |
| 10 | Loiter/speed alerts: one alert per stay in the zone (ack silences the rest of the stay); entry/exit and breach alerts re-alert after an ack | T-208 Notes |
| 11 | UI is acceptable as-is for now; modernise the UI in a later pass, after the remaining enterprise tickets | user, 2026-12-05 |

## 4. Follow-ups carried into later tickets

| From | Item | Owner ticket |
|---|---|---|
| T-102 audit | Schedule `purge_expired_alerts()` daily | Done in T-201 |
| T-103 audit | CSRF deny-by-default; roles read from DB | Done in T-104 |
| T-104 audit | WebSocket handshake: session auth + Origin allowlist; WebSocket version of `current_user` | Done in T-207 |
| T-106 audit | Optional `ca_bundle` setting so the internal ArcGIS CA can be verified | Done in T-108 |
| T-108 | ArcGIS token header vs `?token=`, strict service-name pattern: verify against the real internal server | T-407 |
| T-108 | Permission for writing `data_sources.endpoint_url` | Done in T-109 (`data_sources:manage`) |
| T-109 | `config.changed` is fire-and-forget: worker must reload on start and on a timer | Done in T-201 |
| T-108 | Source-test sample is snake_case; web must adapt | Done in T-110 |
| T-110 | Demo AIS feed is a dev-only stand-in at `/api/v1/feeds/demo-ais` | Worker simulator done in T-202; endpoint removed in T-306 |
| T-201 audit | Worker gets a minimal env; `stop_grace_period: 15s` | Done in T-202 |
| T-201/T-203 audit | Error redaction: decrypted secret value + remaining edge cases (escaped quotes, double encoding, JSON arrays, `auth=`/`pwd=`) | T-205 |
| T-202 audit | Bound the worker queue by total tracks, not batches | Done in T-206 |
| T-207 audit | Overflow-safe parsing, pubsub resync, non-refreshing WS revalidation, per-session socket cap | Done in T-208 |
| T-208 audit | Publish `alert.updated` after ack/resolve and apply it in the web | Done in T-306 |
| T-307 audit | E2E `ignoreHTTPSErrors` only for localhost | Done in T-308 |
| T-203 | Local `infra/compose/.env` `EGRESS_ALLOWLIST` overrides the dev default; it must list `opensky-network.org,api.adsb.lol` (added on the dev machine) | env setup |
| T-107 | Web still calls legacy weather routes until the authenticated web client exists | Done in T-110 |

## 5. Open Low audit findings (not fixed, by the one-fix-round rule)

Each ticket file has the full list under "Open audit findings". The main themes:

- **Ops hardening:**
  - Advisory lock for migrations when running multiple replicas (T-102).
  - Production guard on `make db-downgrade` (T-102).
  - `vtc_app` password rotation command (T-105).
  - Explicit `EGRESS_ALLOWLIST` required in production (T-107).
- **Auth polish:**
  - `__Host-` cookie prefix (T-103).
  - Break-glass unlock CLI against admin lockout DoS (T-103).
  - Eager dummy hash (T-103).
  - Explicit "authenticated" allowlist (T-104).
  - Refuse catch-all mounts (T-104).
- **Data and PDPA:**
  - Clear roles and block re-activation for erased users (T-105).
  - 6to4 IP truncation (T-105).
  - Audit-viewer `?user=` alias (T-105).
- **safe_fetch:**
  - Try every vetted address (T-106/T-107).
  - Raw deflate fallback (T-106).
  - Error on truncated or multi-member gzip (T-106).
  - Proxy README wording (T-106).
- **Tests:**
  - Geofence-radius and default-basemap constraints (T-102).
  - Concurrent last-admin race (T-104).
  - Role-list consistency (T-104).
  - Shared fixtures in `conftest.py` (T-104).
- **Worker (T-201–T-203):**
  - Heartbeat is liveness only; healthcheck path hardcoded (T-201).
  - Health report race between "ok" and "error" (T-201).
  - `auto_off_minutes` has no upper bound; no per-provider quota guard (adsb.lol 500/day); adsb_v2 normaliser keeps the Thailand box (T-203).
  - Snapshot retry counts the whole bulk; stale reports re-accepted after expiry; hold-down not restored after restart; Lua not Redis-Cluster compatible (T-206).
  - Perf smoke headroom on CI; no role-change-close test (T-207).
  - Fixed 18 s alert cooldown (not per rule); by_type/by_group rules need asset metadata nobody fills yet; socket cap per process (T-208).
- **Web and E2E (T-305–T-308):**
  - Antimeridian bbox clamp; fleet-group filter/colours empty for live tracks (T-306).
  - Lint rule gaps for `.ts` popup builders; preferences PATCH not rate-limited; server error texts English-only (T-307).
  - E2E global setup should refuse non-simulator targets; teardown per-step try/catch; failure artifacts hold throwaway credentials; retry-safe zone names (T-308).

- **Receivers (T-204):** SBS track/speed range checks; UDP trusts sender IP only (spoofable on LAN); silent flusher death; disconnect shows only as stale `last_ok_at`; AIS ship type/dims dropped (no domain fields); no compose UDP port mapping.
- **Observability (T-402):** Loki has no retention; compose comment on trusted fastapi peers; Alloy Docker socket (root-equivalent); worker metrics bind 0.0.0.0; postgres exporter lacks `pg_monitor`; Redis span volume (no sampling).

Suggestion: schedule one "hardening sweep" ticket before Core done (T-308) to close these.

## 6. Environment notes

- **Docker:** Rancher Desktop. CLI at `~/.rd/bin/docker`.
- **PATH:** `export PATH="$HOME/.rd/bin:$HOME/.local/bin:$PATH"`.
- **uv:** at `~/.local/bin`.
- **pnpm:** via `corepack pnpm`.
- **openssl:** the Intel Homebrew build is broken, so use `make certs OPENSSL=/usr/bin/openssl`.
- **Local stack:**
  - `make up`, then open https://localhost:8443 (self-signed dev cert).
  - Secrets are in `infra/compose/.env`: gitignored, chmod 600, never commit.
  - `make up` generates `VTC_APP_DB_PASSWORD` if it is missing.
- **First admin:** `docker compose -f infra/compose/compose.yml -f infra/compose/compose.dev.yml --env-file infra/compose/.env exec fastapi vtc-admin create-admin --email you@example.com`. The password is read from the prompt.
- **Test accounts (one per role):** `infra/compose/.env.test-users` (gitignored, chmod 600): `admin@`, `viewer@`, `dispatcher@`, `gis-admin@vtc.test`.
- **Legacy server:** removed in T-110; `make dev` runs uvicorn (reload) + Vite.
- **Dev DB leftovers:** smoke-test users from T-103 to T-107 (`smoke-*@vtc.local`, `smoke-t107@vtc.test`); T-201 admins `smoke-t201*-*@vtc.local` and the disabled source `smoke-t201-sim`; 14 smoke `assets` rows (T-206); 24 erased e2e users, ~83 resolved alerts and disabled admin `e2e-admin-a1e644@vtc.test` (T-308). A clean dev DB needs a volume reset (`down -v`).
- **E2E:** `make e2e` against the running dev stack; credentials from env (`E2E_*`), see README. Playwright Chromium in `~/Library/Caches/ms-playwright`.
- **Free feeds:** local `infra/compose/.env` `EGRESS_ALLOWLIST` must include `opensky-network.org,api.adsb.lol`.

## 7. Not yet verified

- **CI on GitHub:** pushed to a private repo; the first Actions runs have not been checked yet (no `gh` CLI here).
- **Visual check of the UI:** done by the user on 2026-12-05 via `make up-obs` (https://localhost:8443): acceptable for now. A UI modernisation pass is planned later.
- **Enterprise overlay:** the enterprise compose overlay has not been run on a real host (T-408).
- **Load:** no load test with 100 concurrent users yet (T-405).
- **Receivers (T-204):** tested with recorded samples and a local replay server only; no real AIS/ADS-B receiver yet (SPEC §9.3 Q2).
- **Tracing (T-402):** a regression in the audit fix made every API request return 500 when tracing was on (`make up-obs`); fixed and verified live (login works, traces reach Tempo).
- **CI e2e job:** never run on GitHub yet; < 10 min target unconfirmed.
- **Canvas fps on the MD laptop:** row in `docs/perf/T-305-canvas.md` still empty.

## 8. Next steps

1. **User checks:** check the GitHub Actions run (incl. the `e2e` job); measure the canvas bench on the MD laptop. The first browser look is done.
2. **Optional hardening sweep** before Enterprise: close the Low findings above (one ticket).
3. **Enterprise track (remaining):** T-404 runbooks and T-405 load test can start now. Waiting on the user: T-408/T-407 (on-prem host, DNS/CA, VPN subnet, registry), T-205 (commercial provider + API key), T-401 (Entra ID tenant), T-403 (notification channels). T-406 security review last.
4. **UI modernisation (later):** a separate pass, to be planned as a ticket.
5. **Try the observability stack:** `make up-obs`, Grafana on http://127.0.0.1:3000 (user `admin`), password in `infra/compose/.env`.
