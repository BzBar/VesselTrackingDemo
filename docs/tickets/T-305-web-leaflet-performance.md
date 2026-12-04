# T-305: Leaflet performance for 2k tracks

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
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
- [ ] Selection, follow and inspector still work

## Tests
- Benchmark result recorded in `docs/perf/`
