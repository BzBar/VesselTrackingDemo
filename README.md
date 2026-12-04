# Vessel & Helicopter Tracking Console

A console for tracking vessels (AIS) and helicopters (ADS-B) around the Gulf of Thailand, with geofence alerts, marine weather layers and GIS overlays (Shapefile, ArcGIS).

> Status: prototype under refactoring toward an enterprise edition.
> - Architecture, gap analysis and roadmap: [SPEC.md](SPEC.md)
> - Implementation tickets and execution order: [docs/tickets/README.md](docs/tickets/README.md)

## Run locally

**Prerequisites:** Node.js ≥ 22.18 and pnpm (bundled with Node through corepack: `corepack pnpm ...`).

```bash
pnpm install
cp .env.example .env   # set ADMIN_PASSCODE and ADMIN_SESSION_SECRET
pnpm dev               # http://localhost:3000
```

## Production build

```bash
pnpm build
pnpm start             # serves dist/ on $PORT (default 3000)
```

## Scripts

| Script | What it does |
|---|---|
| `pnpm dev` | Express API with Vite middleware (hot reload) |
| `pnpm build` | Build the web app into `dist/` |
| `pnpm start` | Run the server in production mode |
| `pnpm lint` | Type-check with `tsc --noEmit` |
