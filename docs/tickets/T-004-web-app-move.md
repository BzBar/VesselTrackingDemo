# T-004: Move SPA into apps/web, self-host fonts, env config

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-003](T-003-domain-python-fixtures.md) |
| Blocks | [T-110](T-110-web-auth-client.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Make `apps/web` a standalone Vite app that talks to the API through a configurable base URL.

## Context
- `src/**`, `index.html`, `vite.config.ts`
- `index.html` loads Google Fonts
- `server.ts` mounts Vite middleware

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Move `src/`, `index.html`, Vite config to `apps/web`
- Self-host DM Sans, JetBrains Mono, Plus Jakarta Sans (fontsource)
- `VITE_API_BASE_URL` + Vite dev proxy to `/api` and `/ws`
- Move `server.ts` to `legacy/server.ts` as API-only (no Vite middleware) so the UI keeps working until the FastAPI endpoints replace it

**Out**
- Refactoring components (Phase 3)

## Acceptance criteria
- [ ] `make dev` runs web + legacy API and the app works as before
- [ ] No requests to fonts.googleapis.com
- [ ] `pnpm --filter web build` outputs static files

## Tests
- Manual smoke; build check
