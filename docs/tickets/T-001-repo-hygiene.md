# T-001: Repo hygiene and working prod start

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | S (≤ 0.5 day) |
| Status | done |
| Depends on | None |
| Blocks | [T-002](T-002-monorepo-scaffold.md) |
| Agent | main agent |
| Audit | not required |

## Goal
Put the project under git and remove AI Studio leftovers so later work starts clean.

## Context
- `package.json` (name `react-example`, unused `@google/genai`, `start` runs `node server.ts`)
- `.aistudio/`
- `vite.config.ts` (`DISABLE_HMR` comments)
- `README.md` (AI Studio banner)
- SPEC §3 G13, G17

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `git init`, review `.gitignore` (add Python: `.venv/`, `__pycache__/`, `.mypy_cache/`, `.ruff_cache/`)
- Rename package to `vessel-tracking-console`
- Remove `@google/genai` and `.aistudio/`
- Fix `start` (`tsx server.ts` or compiled output) and read `PORT` from env
- Replace README with a project README that links SPEC.md
- Use pnpm only; drop `bun.lock`

**Out**
- Monorepo restructuring (T-002)

## Acceptance criteria
- [x] `pnpm build && pnpm start` serves the app in production mode
- [x] `PORT=8080` changes the listen port
- [x] No reference to `@google/genai` or AI Studio remains (`grep -ri` clean)
- [x] Initial commit made by the user's configured git identity

## Tests
- Manual: run dev and prod start, load the map
