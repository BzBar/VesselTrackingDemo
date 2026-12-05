# T-307: i18n TH/EN and accessibility

| Field | Value |
|---|---|
| Track | core |
| Phase | C3 Live data & alerts |
| Size | M (≤ 1 day) |
| Status | done (audit PASS) |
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
- [x] No hard-coded UI strings left (lint rule)
- [x] axe has no serious violations on main screens

## Tests
- Playwright + axe

## Notes
- Audit PASS (no High/Medium). `users.locale` (`th`|`en`, NULL = not chosen; migration 0006); `PATCH /api/v1/auth/me/preferences` (own row only, CSRF, strict enum, audited as `preferences_updated`); `/me` and login return `locale`.
- i18next with typed keys (`apps/web/src/i18n/*`, namespaces common/map/ops/admin). Order: saved server choice → localStorage → browser → Thai. Thai dates use the Gregorian calendar (`th-TH-u-ca-gregory`). Switcher in the header and on the login page. Domain codes and feed data are not translated.
- Lint: `eslint-plugin-i18next` `no-literal-string` (JSX text + aria-label/title/placeholder/alt/label).
- A11y: geofence dialog focus trap + Esc + focus return; map dropdowns as disclosure panels (`aria-expanded`); labelled icon buttons/controls; visible focus and AA contrast in both themes; keyboard route to canvas tracks via the Live Operations list; live region for open-alert count.
- Playwright + axe (`e2e/`, `make e2e`, not in CI yet): no serious/critical violations on the main screens in th/en and light/dark. Chromium downloaded to `~/Library/Caches/ms-playwright`.

## Open audit findings (Low, not fixed)
- `e2e/playwright.config.ts:13` `ignoreHTTPSErrors` applies to any `E2E_BASE_URL` → only for localhost (**must do in T-308**).
- Lint gaps: lowercase single words, non-JSX strings and `.ts` popup builders pass the rule (no leftover English found today) → add `apps/web/src/map/**/*.ts` with `mode: 'all'`.
- Preferences PATCH has no rate limit (each call writes an audit row; same as other authenticated writes).
- Server error texts (409/422) and seed catalog names stay English; login page is dark-only (axe checked dark only); details panel and alert rows don't close on Esc.
