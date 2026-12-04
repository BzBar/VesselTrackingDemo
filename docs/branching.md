# Branching and promotion

One codebase for every environment (SPEC §5.10, D11). Branches only **promote** code; they never hold
environment-specific code. What differs per environment is `APP_PROFILE` plus env/mounts
(`infra/compose/compose.dev.yml` vs `compose.enterprise.yml`).

| Branch | Environment | `APP_PROFILE` |
|---|---|---|
| `develop` (default) | local / dev stack (`make up`) | `development` |
| `enterprise_test` | enterprise test host (T-408) | `enterprise_test` |
| `main` | production, tagged `vX.Y.Z` | `production` |

```text
feat/T-xxx ──► develop ──PR──► enterprise_test ──PR──► main (prod, tag vX.Y.Z)
                  ▲                                      │
                  └──────────── hotfix/* ◄───────────────┘
```

## Feature work

1. Branch `feat/T-xxx-short-name` from `develop`.
2. Open a PR into `develop`; CI (Python + Web) must be green and the PR reviewed.
3. Squash-merge with a conventional commit title (`feat: ...`, `fix: ...`).

## Promotion (develop → enterprise_test → main)

1. Open a PR `develop` → `enterprise_test`. Merge with a **merge commit** (no squash/rebase) so the
   commit SHAs stay the same as on `develop`.
2. Deploy to the test host the images CI built for that SHA (see below) and verify there.
3. Open a PR `enterprise_test` → `main`, merge with a merge commit, tag `vX.Y.Z` on `main`.
4. Deploy the **same** images to production.

Merges only go one way. Never merge `main` or `enterprise_test` back into `develop` except via a hotfix.

## Build once, promote the same SHA

- CI job `images` (`.github/workflows/ci.yml`) builds `vtc-web:<sha>` and `vtc-api:<sha>` on every push to
  `develop`, `enterprise_test` and `main`. The API image carries the SHA as `APP_VERSION`, visible in
  `GET /api/v1/config/public` and in the web profile badge tooltip.
- Deploy by SHA tag, never by branch name, and never rebuild for a later stage: the image tested on
  `enterprise_test` is the image that runs in production. Only env (`APP_PROFILE`, secrets, hosts, certs) changes.
- TODO(T-408): the registry is not chosen yet, so CI builds but does not push. Once it exists, push
  `<registry>/vtc-*:<sha>` from `develop` and add a promote step that re-tags (not rebuilds) that SHA.

## Hotfix

1. Branch `hotfix/short-name` from `main`.
2. PR into `main` (review + green CI), merge, tag `vX.Y.(Z+1)`, deploy that SHA.
3. Merge `main` back into `enterprise_test` and `develop` (PRs) so the fix is not lost on the next promotion.

## Branch protection (apply once a remote exists)

For `develop`, `enterprise_test` and `main`:

- Require a pull request before merging, with at least 1 approval; dismiss stale approvals on new commits.
- Require status checks to pass: `Python (ruff, mypy, pytest)`, `Web (eslint, prettier, tsc, build)`;
  require branches to be up to date before merging.
- Block force pushes and branch deletion; include administrators.
- `main` and `enterprise_test`: restrict who can push/merge to release maintainers; allow PRs only from
  `develop` / `enterprise_test` / `hotfix/*` respectively.
- Set `develop` as the default branch.
