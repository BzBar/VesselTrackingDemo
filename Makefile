# One command surface for Python (uv) and web (pnpm). See SPEC §5.2, §7.
export PATH := $(HOME)/.local/bin:$(PATH)
PNPM := corepack pnpm

.PHONY: help setup dev build lint typecheck test fmt fixtures

help: ## List targets
	@grep -E '^[a-z]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

setup: ## Install all Python and Node dependencies
	uv sync --all-packages --locked
	$(PNPM) install --frozen-lockfile

dev: ## Run legacy API (:3001) and web dev server (:5173, proxies /api) together
	@trap 'kill 0' EXIT; $(PNPM) exec tsx watch legacy/server.ts & $(PNPM) --filter @vtc/web dev

build: ## Build the web app into apps/web/dist
	$(PNPM) --filter @vtc/web build

lint: ## ruff, ruff format --check, eslint, prettier --check
	uv run ruff check .
	uv run ruff format --check .
	$(PNPM) exec eslint .
	$(PNPM) exec prettier --check .

typecheck: ## mypy --strict and tsc --noEmit
	uv run mypy
	$(PNPM) exec tsc --noEmit
	$(PNPM) exec tsc -p apps/web --noEmit

test: ## pytest (vtc_domain coverage >= 90%) and vitest
	uv run pytest --cov=vtc_domain --cov-report=term-missing --cov-fail-under=90
	$(PNPM) --filter @vtc/web test

fixtures: ## Regenerate packages/fixtures/*.json from the TS originals
	$(PNPM) exec tsx scripts/gen-fixtures.ts

fmt: ## Auto-fix lint and format Python and web files
	uv run ruff check --fix .
	uv run ruff format .
	$(PNPM) exec eslint --fix .
	$(PNPM) exec prettier --write .
