# T-002: Polyglot monorepo scaffold and shared tooling

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-001](T-001-repo-hygiene.md) |
| Blocks | [T-003](T-003-domain-python-fixtures.md), [T-005](T-005-ci-pipeline.md), [T-006](T-006-docker-compose.md) |
| Agent | `coding-agent` |
| Audit | not required |

## Goal
Create the pnpm + uv workspace from SPEC §5.2 with one command surface for lint, typecheck and test.

## Context
- SPEC §5.2 Monorepo Layout, §7
- Current single-package layout (`src/`, `server.ts`)

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- `pnpm-workspace.yaml` with `apps/web`
- uv workspace (`pyproject.toml` at root) with `apps/api`, `apps/worker`, `packages/vtc_domain` (empty, importable packages, Python 3.12+)
- `packages/fixtures/` (empty JSON dir + README)
- ruff + mypy --strict config; ESLint (typescript-eslint strict) + Prettier for web
- `Makefile` (or justfile): `setup`, `lint`, `typecheck`, `test`, `fmt`
- pre-commit hooks (ruff, prettier)
- Keep the current app runnable until T-004 moves it

**Out**
- Moving source code (T-003, T-004)
- Docker (T-006)

## Acceptance criteria
- [ ] `make setup lint typecheck test` passes on a clean clone
- [ ] `uv run python -c 'import vtc_domain'` works
- [ ] Existing app still starts

## Tests
- The `make` targets themselves
