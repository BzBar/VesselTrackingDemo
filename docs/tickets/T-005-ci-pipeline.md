# T-005: CI pipeline

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | S (≤ 0.5 day) |
| Status | done |
| Depends on | [T-002](T-002-monorepo-scaffold.md) |
| Blocks | [T-007](T-007-env-profiles-branching.md) |
| Agent | main agent |
| Audit | not required |

## Goal
Run lint, typecheck, test and build for Python and web on every push/PR.

## Context
- `Makefile` targets from T-002
- SPEC §7

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- CI workflow (GitHub Actions or GitLab CI, chosen with the remote) with uv and pnpm caches
- Jobs: python (ruff, mypy, pytest + coverage), web (eslint, tsc, vitest, build)
- Fail on any error

**Out**
- Image build/publish (added in T-006)

## Acceptance criteria
- [ ] Pipeline green on main
- [ ] A deliberately failing test turns it red

## Tests
- One failing and one passing run
