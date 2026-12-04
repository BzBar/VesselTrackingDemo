# T-202: Simulator adapter for dev/test

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | S (≤ 0.5 day) |
| Status | todo |
| Depends on | [T-201](T-201-worker-adapter-framework.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Move the client-side simulation into a worker adapter that can generate up to 2k tracks.

## Context
- `App.tsx:320-380` simulation tick
- `INITIAL_FLEET` waypoints
- `vtc_domain.spatial` (move along bearing, bearing)
- FR-10

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `simulator` adapter: seed fleet or N synthetic tracks, tick rate
- Enabled only when `FEATURE_SIMULATOR=true`

**Out**
- Removing the client simulation (T-306)

## Acceptance criteria
- [ ] Same movement as today for the seed fleet (fixture check)
- [ ] Sustains 2k tracks at 1 Hz with headroom

## Tests
- Unit test of tick math; perf smoke
