# Vessel & Helicopter Tracking Console

A console for tracking vessels (AIS) and helicopters (ADS-B) around the Gulf of Thailand, with geofence alerts, marine weather layers and GIS overlays (Shapefile, ArcGIS).

> Status: prototype under refactoring toward an enterprise edition.
> - Architecture, gap analysis and roadmap: [SPEC.md](SPEC.md)
> - Implementation tickets and execution order: [docs/tickets/README.md](docs/tickets/README.md)

## Run locally

**Prerequisites:** Node.js ≥ 22.18 and pnpm (bundled with Node through corepack: `corepack pnpm ...`), plus the
FastAPI prerequisites below (PostgreSQL and Redis, e.g. from `make up`).

```bash
make setup             # uv sync + pnpm install
make dev               # FastAPI with reload on :8000 (env vars below) + web http://localhost:5173
```

The web app (`apps/web`) is a standalone Vite SPA; everyone signs in first (accounts: `vtc-admin create-admin`,
then the Users tab). In dev, Vite proxies `/api` (incl. the `/api/v1/ws` WebSocket) to `API_PROXY_TARGET` (default `http://localhost:8000`).
Its typed API client is generated from the FastAPI OpenAPI: run `make gen-client` after changing a route or
schema (CI fails when `apps/web/src/api/schema.d.ts` is stale).

### FastAPI service (`apps/api`)

Needs Python 3.12+ and [uv](https://docs.astral.sh/uv/). The app refuses to start until these are set:

```bash
export SESSION_SECRET=$(openssl rand -hex 32)
export SECRETS_KEY=$(uv run python -c 'from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())')
export DATABASE_URL=postgresql+asyncpg://vtc:PASSWORD@localhost:5432/vtc
export REDIS_URL=redis://localhost:6379/0
export ALLOWED_ORIGINS=http://localhost:5173 ALLOWED_HOSTS=localhost,127.0.0.1
make dev-api           # uvicorn with reload on :${API_PORT:-8000}; docs at http://localhost:8000/api/docs
```

Database: `make db-migrate` applies the Alembic migrations to `DATABASE_URL` (the compose `fastapi` service does
this on start), `make db-seed` loads dev reference data (facilities, demo geofences, shared sector bookmarks,
OSM/CARTO/Esri basemaps; refuses `APP_PROFILE=production`). Migration 0004 also inserts those 4 basemaps when
`APP_PROFILE=development` (pinned by `compose.dev.yml`, so `make up` has them); any other or unset profile skips it. `make db-downgrade` and `make db-revision MSG=...`
roll back and autogenerate. Alerts resolved over 1 year ago are purged by `purge_expired_alerts()`; the worker
(T-201) runs it daily. `audit_log` is append-only (UPDATE, DELETE and TRUNCATE are rejected).
Migration 0002 creates the runtime role `vtc_app` (DML on app tables, only INSERT/SELECT on `audit_log`, owns
nothing so no DDL and no trigger changes); it gets LOGIN with `VTC_APP_DB_PASSWORD` if that is set when migrating.
The stack migrates as the owner (`MIGRATION_DATABASE_URL`) and serves as `vtc_app` (`DATABASE_URL`). `make test` runs PostGIS integration tests in Docker; `make test-unit` skips them.

Basemaps (T-304): `GET /api/v1/basemaps` drives the map; GIS Admins manage the list in the GIS tab. Each user's pick
is kept in this browser per user id; otherwise the current theme's default wins, then the theme-less default, then the
first by label. Browsers refetch the list on focus and every 60 s. Tiles load directly from the browser: the proxy CSP
sets no `img-src`/`connect-src`, so any tile host works. An environment that tightens the CSP (`proxy/default.conf`)
must list its tile hosts in `img-src` and its ArcGIS hosts in `connect-src` (the browser reads `MapServer?f=json`).

`/healthz` is liveness; `/readyz` checks PostgreSQL and Redis (503 names the one that is down).
`APP_PROFILE` (`development` | `enterprise_test` | `production`) adds HSTS outside development and hides the docs in production.

Auth (`/api/v1/auth/{csrf,login,logout,me}`): Redis sessions in the `vtc_session` cookie, double-submit CSRF
(`vtc_csrf` cookie echoed in `X-CSRF-Token`; call `GET /auth/csrf` before login), login lockout and per-IP limits.
Tunables: `SESSION_IDLE_MINUTES` (30), `SESSION_ABSOLUTE_HOURS` (12), `LOGIN_WINDOW_MINUTES` (15),
`LOGIN_IP_MAX_FAILURES` (30), `LOCKOUT_MAX_FAILURES` (5), `LOCKOUT_MINUTES` (15). The first admin is created only
from a shell (password prompted, or first stdin line; never argv): `uv run vtc-admin create-admin --email you@corp`,
or on the stack `docker compose -f infra/compose/compose.yml -f infra/compose/compose.dev.yml --env-file infra/compose/.env exec fastapi vtc-admin create-admin --email you@corp`.

Outbound (T-106): server-side HTTP goes through `vtc_api.net.safe_fetch` only. A host must be on
`EGRESS_ALLOWLIST` (exact or `*.suffix`, dev default: Open-Meteo/RainViewer/OpenSky/adsb.lol) or on
`INTERNAL_ALLOWLIST` (`host:port`, empty by default); every DNS answer is checked and the request is pinned to it.
With `HTTPS_PROXY`, internet hosts go via the proxy, which then does the IP pinning; internal hosts never do.
`CA_BUNDLE` (PEM path, checked at startup) adds an internal CA to the trusted roots; `SSL_CERT_FILE` is ignored.

ArcGIS and source test (T-108): `POST /api/v1/gis/arcgis/probe` (`{"url": ...}`) and
`GET /api/v1/gis/arcgis/feature?url=...` (GIS Admin) accept ArcGIS REST MapServer/FeatureServer URLs only;
the feature query is forced to `f=geojson&outSR=4326`, at most 500 features, scalar properties only.
ArcGIS tokens live server-side in `ARCGIS_TOKENS` (JSON `{"host": "token"}`, sent as `X-Esri-Authorization`);
a URL carrying `token=` is refused. `POST /api/v1/sources/{id}/test` (System Admin) decrypts the source's
stored credential with `SECRETS_KEY`, calls it, and returns a count plus 3 normalised tracks; never the
secret or raw upstream body. Upstream failures answer 422 (URL not allowed), 502 or 504 with an error code.

Weather (T-107): `GET /api/v1/weather/{wind,marine,radar}` (map view permission) return the legacy payloads
from Open-Meteo/RainViewer via `safe_fetch`, cached in Redis (live 10 min, fallback 1 min, one upstream call
per feed at a time); any upstream failure returns the legacy `fallback-*` payload. Wind grid: `WEATHER_LAT_MIN`
(5.5), `WEATHER_LAT_MAX` (15.5), `WEATHER_LON_MIN` (96.5), `WEATHER_LON_MAX` (105.5), `WEATHER_GRID_COLS` /
`WEATHER_GRID_ROWS` (7, max 20). The dev stack defaults `EGRESS_ALLOWLIST` to the three weather hosts.

`GET /api/v1/auth/me` also returns `permissions` (effective, from the SPEC §5.7 matrix); the web hides tabs and
actions with it, the API still checks every call. Live tracks and alerts reach the web over `/api/v1/ws` (T-306);
with `FEATURE_SIMULATOR` on (dev stack) the worker simulator source (T-202) feeds demo tracks.
Own receivers (T-204): an `ais_nmea` (NMEA `!AIVDM`/`!AIVDO`, TCP or UDP) or `adsb_sbs` (SBS-1 CSV, TCP, port
30003) source takes config `{"host", "port", "transport": "tcp"|"udp", "flush_interval_s": 1}`; `host:port` must be
on `INTERNAL_ALLOWLIST`. UDP listens on `port` in the worker and accepts datagrams from that host's IP only.

Audit (T-105): every login, logout and user change writes one `audit_log` row in the same transaction (the
change fails if the row cannot be written); any other mutating `/api/v1` request by a signed-in user gets a
generic row (method, route template, status). Rows hold the actor's user id only, a redacted before/after diff
(no secrets, emails or names), the IP truncated to /24 (IPv4) or /48 (IPv6), request id and user agent.
System Admins read them with `GET /api/v1/audit?user_id=&action=&entity=&from=&to=&limit=&before_id=` and
`GET /api/v1/audit/export.csv` (same filters, newest 50,000 rows, formula cells prefixed with `'`).
PDPA erasure: `POST /api/v1/users/{id}/erase` pseudonymises the user (email `erased-<uuid>@invalid`, name and
password removed, disabled, sessions ended); audit rows stay. Not allowed on yourself or the last active admin.

## Production build

```bash
make build             # static files in apps/web/dist/
```

Serve `apps/web/dist/` from any static host. Set `VITE_API_BASE_URL` at build time when the API is on another origin
(default empty = same origin). `pnpm preview` serves the build locally and proxies `/api` like the dev server.

## Run with Docker

**Prerequisites:** Docker with Compose v2, `make`, `openssl`.

```bash
cp infra/compose/.env.example infra/compose/.env   # set POSTGRES_PASSWORD, SESSION_SECRET, SECRETS_KEY;
                       # make up generates VTC_APP_DB_PASSWORD (runtime DB role) if empty
make certs             # self-signed dev cert in infra/compose/certs/ (not committed)
make up                # build + start; then open https://localhost:8443
make ps                # health of every service
make logs              # follow logs; `make down` stops (volumes are kept)
```

The proxy (Nginx) terminates TLS and routes `/` to `web`; `/api/v1/` (incl. the `/api/v1/ws` WebSocket), `/healthz` and `/readyz` to
`fastapi`; any other `/api/*` path is 404 (the legacy Express server is retired).
Clients outside `ALLOWED_CIDRS` get 403; Host names outside `ALLOWED_HOSTS` are dropped. The `worker` service runs
the track adapters, reloads `data_sources` on `config.changed` and every 30 s, and purges expired alerts daily.

`make up` runs `compose.yml` + `compose.dev.yml` (`APP_PROFILE=development`, simulator on, Mailpit UI on
http://127.0.0.1:8025). `make up-enterprise` runs `compose.yml` + `compose.enterprise.yml` (`APP_PROFILE` and
`TLS_CERT_DIR` from `.env`); add `STACK=enterprise` to `make ps|logs|down`. The web app reads its profile from
`GET /api/v1/config/public` at boot. Branch and promotion flow: [docs/branching.md](docs/branching.md).

### Observability (`make up-obs`)

`make up-obs` is `make up` plus the `observability` compose profile (`compose.observability.yml`, configs in
`infra/compose/observability/`): OpenTelemetry collector, Tempo (traces), Prometheus (metrics + alert rules),
Loki + Alloy (every container's stdout), postgres/redis exporters and Grafana. Add `STACK=enterprise` for the
enterprise stack; `make down` also stops these services.

- Grafana: http://127.0.0.1:3000, user `admin`, password `GRAFANA_ADMIN_PASSWORD` from `infra/compose/.env`
  (generated on the first `make up-obs`; Grafana refuses to start without one). Dashboard **VTC / VTC overview**:
  firing alerts, ingest rate and last-ok age per source, fusion lag, geofence latency, WebSocket clients,
  upstream errors, adapter restarts, queue drops, PostgreSQL, Redis, warning/error logs.
- Prometheus: http://127.0.0.1:9090 (`/alerts`). Rules: `infra/compose/observability/alerts.yml`, unit-tested
  with `promtool test rules` (`alerts.test.yml`). `SourceStopped` fires when an enabled source has delivered
  nothing for max(5 min, 3 poll intervals); a disabled source never alerts. No paging integration.
- Only Grafana and Prometheus publish ports, on host loopback. FastAPI serves `/metrics` on the internal network
  (the proxy answers 404); the worker serves metrics on port 9464 (`WORKER_METRICS_PORT`, 0 = off).
- Traces are on only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set (`make up-obs` sets the collector); tests and
  `make dev` send nothing.
- Alloy reads the Docker socket to tail container logs; that is root-equivalent, so run this profile on a
  trusted host only.

### E2E smoke tests (Playwright)

`make e2e` runs `e2e/` (critical paths per role, plus the axe scan) against a running stack, one test at
a time. It needs a System Admin made with `vtc-admin`; the suite creates the other role users and a
seed-fleet simulator source, and its teardown removes what it made (users are erased, alerts resolved).

```bash
export E2E_ADMIN_EMAIL=e2e-admin@vtc.test
read -rs E2E_ADMIN_PASSWORD && export E2E_ADMIN_PASSWORD   # >= 12 chars, never on the command line
printf '%s\n' "$E2E_ADMIN_PASSWORD" | docker compose -f infra/compose/compose.yml \
  -f infra/compose/compose.dev.yml --env-file infra/compose/.env exec -T fastapi \
  vtc-admin create-admin --email "$E2E_ADMIN_EMAIL"           # once
pnpm exec playwright install chromium                         # once
make e2e
```

`E2E_BASE_URL` defaults to `https://localhost:8443`; TLS errors are ignored only for localhost/127.0.0.1.
CI (`e2e` job) builds the stack with fresh generated secrets, bootstraps the admin the same way and uploads
the Playwright report and traces when it fails. The shapefile fixture is generated:
`uv run python e2e/fixtures/make_shapefile.py`.

## Scripts

| Script | What it does |
|---|---|
| `pnpm dev` | `make dev`: FastAPI (reload) + Vite dev server |
| `make dev-api` | FastAPI service with reload (env vars above) |
| `pnpm build` | Build the web app into `apps/web/dist/` |
| `pnpm preview` | Serve `apps/web/dist/` with the `/api` proxy |
| `pnpm lint` | Type-check root and `apps/web` with `tsc --noEmit` |
