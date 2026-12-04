# Vessel & Helicopter Tracking Console

A console for tracking vessels (AIS) and helicopters (ADS-B) around the Gulf of Thailand, with geofence alerts, marine weather layers and GIS overlays (Shapefile, ArcGIS).

> Status: prototype under refactoring toward an enterprise edition.
> - Architecture, gap analysis and roadmap: [SPEC.md](SPEC.md)
> - Implementation tickets and execution order: [docs/tickets/README.md](docs/tickets/README.md)

## Run locally

**Prerequisites:** Node.js ≥ 22.18 and pnpm (bundled with Node through corepack: `corepack pnpm ...`).

```bash
make setup             # or: corepack pnpm install
cp .env.example .env   # set ADMIN_PASSCODE and ADMIN_SESSION_SECRET
make dev               # web http://localhost:5173, legacy API http://localhost:3001
```

The web app (`apps/web`) is a standalone Vite SPA. The legacy Express server (`legacy/server.ts`) is API-only.
In dev, Vite proxies `/api` and `/ws` to `API_PROXY_TARGET` (default `http://localhost:3001`).

## Production build

```bash
make build             # static files in apps/web/dist/
pnpm start             # legacy API only, on $PORT (default 3001)
```

Serve `apps/web/dist/` from any static host. Set `VITE_API_BASE_URL` at build time when the API is on another origin
(default empty = same origin). `pnpm preview` serves the build locally and proxies `/api` like the dev server.

## Scripts

| Script | What it does |
|---|---|
| `pnpm dev` | `make dev`: legacy API (tsx watch) + Vite dev server |
| `pnpm dev:api` | Legacy API only, with reload |
| `pnpm build` | Build the web app into `apps/web/dist/` |
| `pnpm start` | Run the legacy API (`node legacy/server.ts`) |
| `pnpm preview` | Serve `apps/web/dist/` with the `/api` proxy |
| `pnpm lint` | Type-check root and `apps/web` with `tsc --noEmit` |
