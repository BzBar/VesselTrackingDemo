# T-305: Leaflet performance for 2k tracks

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done |
| Depends on | [T-302](T-302-web-split-map-viewport.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Keep the map smooth at the target scale without changing map engine.

## Context
- Leaflet DOM markers per asset (G12)
- NFR-1

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Canvas renderer for tracks (rotated icons drawn on canvas, hit-testing for hover/click)
- Trails as a single canvas layer; batch updates per animation frame
- Benchmark page with 2k synthetic tracks

**Out**
- Map engine change

## Acceptance criteria
- [ ] 2k moving tracks ≥ 30 fps on an MD laptop
- [x] Selection, follow and inspector still work

## Tests
- Benchmark result recorded in `docs/perf/`

## Notes
- Visual/performance change: no audit-agent run (per workflow rules); main agent re-ran the gate, the build, and checked the bench page is not in `dist` and no `innerHTML` is used with feed data.
- `map/layers/canvasLayer.ts` (`CanvasLayer` + `frameBatcher`: ≤ 1 draw per animation frame, only when dirty; hidden during zoom animation; DPR-crisp; no pointer events). `trackCanvas.ts` draws pre-rendered icons rotated by heading, stale dimming, selection/alert rings; 32 px screen grid hit-test (nearest within 14 px). Trails: one canvas path per track. Popups still built with textContent.
- Bench: `/?bench=1&n=&hz=&pan=1&follow=1` on the dev server only. Results in `docs/perf/T-305-canvas.md` (headless Chrome, Apple M2): DOM markers 29–38 fps (10–13 fps while panning) → canvas 60 fps (headless cap), p95 frame ≈ 16.7 ms.
- Acceptance "≥ 30 fps on an MD laptop" left unchecked until measured on the real laptop (row in the perf doc).

## Known trade-offs
- Helicopter rotor no longer spins (would force a redraw every frame); trails are a plain line instead of fading dots.
- Click handler reads Leaflet's dragging state through a cast — re-check on a Leaflet upgrade.
- Not yet checked in a normal (non-headless) browser.
