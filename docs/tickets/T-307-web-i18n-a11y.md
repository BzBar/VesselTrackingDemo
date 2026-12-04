# T-307: i18n TH/EN and accessibility

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-303](T-303-web-split-operations-drawer.md) |
| Blocks | None |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Thai and English UI and a basic accessibility pass.

## Context
- FR-11; all UI strings are hard-coded English today

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- i18next with TH/EN, language persisted per user
- Keyboard navigation, focus states, aria labels, contrast in both themes

**Out**
- Translating domain codes (MMSI, ICAO24)

## Acceptance criteria
- [ ] No hard-coded UI strings left (lint rule)
- [ ] axe has no serious violations on main screens

## Tests
- Playwright + axe
