# T-007: Environment profiles and branch strategy

| Field | Value |
|---|---|
| Track | core |
| Phase | C0 Foundation |
| Size | M (≤ 1 day) |
| Status | todo |
| Depends on | [T-006](T-006-docker-compose.md), [T-005](T-005-ci-pipeline.md), [T-101](T-101-fastapi-skeleton.md) |
| Blocks | [T-408](T-408-enterprise-test-env.md) |
| Agent | `coding-agent` |
| Audit | `audit-agent` required (security/server/data) |

## Goal
One codebase for every environment: differences live in `APP_PROFILE` config and pluggable adapters, and branches only promote the same code.

## Context
- SPEC §5.10 Environments, Profiles & Branching, §6.5
- Decisions D11, D12

See [SPEC.md](../../SPEC.md).

## Scope
**In**
- Settings layer with `APP_PROFILE` = development | enterprise_test | production and per-profile defaults
- Startup guards: production refuses simulator, OpenAPI docs, debug, dev cert, default/weak secrets
- `GET /api/v1/config/public` (profile name, enabled features, basemap defaults) for the web runtime config; web reads it at boot instead of build-time env
- Compose split: `compose.yml` + `compose.dev.yml` (Mailpit, seed, dev cert) + `compose.enterprise.yml` (internal CA mount, observability profile placeholder)
- Branches `develop` (default), `enterprise_test`, `main`; CI builds images tagged by commit SHA and runs on all three; document promotion and hotfix flow in `docs/branching.md`; branch protection once a remote exists

**Out**
- Enterprise host setup (T-408)

## Acceptance criteria
- [ ] Same image starts under all three profiles with different behaviour driven only by env
- [ ] Production profile with simulator enabled exits with a clear error
- [ ] Web shows the active profile badge outside production

## Tests
- Unit tests for guards per profile; compose smoke for dev profile
