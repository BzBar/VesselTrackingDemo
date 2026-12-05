# T-305: track rendering benchmark (DOM markers vs canvas)

Target (T-305, NFR-1): 2,000 moving tracks at >= 30 fps on an MD laptop.

## How to run

1. `corepack pnpm --filter @vtc/web dev` (dev server only: `main.tsx` mounts the bench only when
   `import.meta.env.DEV`, so the production build does not contain it).
2. Open `http://localhost:5173/?bench=1`. No login or API needed; no basemap tiles are loaded.
3. Query options: `n` (tracks, default 2000), `hz` (updates per second, default 1), `pan=1`
   (pans the map 3 px every frame, so every frame redraws), `follow=1` (follows track 1).
4. Read the overlay after ~10 s: `fps` = frames over the last 120 rAF callbacks, `p95 frame` =
   95th percentile rAF interval over the last 600 frames.

Every track is upserted on each update through `applyTracks` (the same store path as the live
feed), so trails grow to 26 points. 10% are helicopters, 4% are stale, one is selected.

## Results

Machine: Apple M2, 8 GB. Browser: Chrome 158, **headless** (`--headless=new`, window 1600x900,
driven over CDP), Vite dev server (React dev build). Headless Chrome rasterises in software, so
treat these numbers as relative; please confirm on an MD laptop with a headed Chrome/Edge.

| Renderer | Scenario | fps | p95 frame |
|---|---|---|---|
| Before: DOM markers + SVG trail dots | `?bench=1` (1 Hz, static map) | 29-38 | 133-150 ms |
| Before: DOM markers + SVG trail dots | `?bench=1&pan=1` | 10.6-13.1 | 233-267 ms |
| After: canvas | `?bench=1` (1 Hz, static map) | 60.0 | 16.7 ms |
| After: canvas | `?bench=1&pan=1` | 60.0 | 16.7 ms |
| After: canvas | `?bench=1&hz=10` | 60.0 | 16.7 ms |
| After: canvas | `?bench=1&hz=10&pan=1` | 60.0 | 16.8 ms |
| After: canvas, devicePixelRatio 2 | `?bench=1&hz=10&pan=1` | 60.0 | 16.7 ms |

60 fps is the headless frame cap, so the canvas renderer has headroom left at these settings.

## MD laptop (to fill in)

| Machine | Browser | Scenario | fps | p95 frame |
|---|---|---|---|---|
| | | `?bench=1` | | |
| | | `?bench=1&pan=1` | | |
