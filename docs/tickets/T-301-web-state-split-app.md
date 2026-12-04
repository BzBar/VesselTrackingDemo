# T-301: Web state stores and split App.tsx

| Field | Value |
|---|---|
| Track | core |
| Phase | C2 Frontend refactor |
| Size | L (≤ 2 days) |
| Status | todo |
| Depends on | [T-110](T-110-web-auth-client.md) |
| Blocks | [T-302](T-302-web-split-map-viewport.md), [T-303](T-303-web-split-operations-drawer.md), [T-306](T-306-web-live-data.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Remove the god component so features are independent and renders are cheap.

## Context
- `src/App.tsx` (~1.1k LOC, ~40 useState)
- SPEC §5.6, G10

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Zustand stores (ui, map, selection, layers); server state via TanStack Query
- `features/*` folders
- Live track store outside the React render path
- `App.tsx` < 150 LOC

**Out**
- Live data (T-306)

## Acceptance criteria
- [ ] Behaviour unchanged (checklist of SPEC §2.4)
- [ ] No touched file > 400 LOC
- [ ] A track tick does not re-render drawers/panels (React profiler)

## Tests
- Store unit tests; manual checklist
