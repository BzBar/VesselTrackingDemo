# One command surface for Python (uv) and web (pnpm). See SPEC §5.2, §7.
export PATH := $(HOME)/.local/bin:$(PATH)
PNPM := corepack pnpm

.PHONY: help setup dev dev-api build lint typecheck test fmt fixtures certs up up-enterprise down logs ps

help: ## List targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

setup: ## Install all Python and Node dependencies
	uv sync --all-packages --locked
	$(PNPM) install --frozen-lockfile

dev: ## Run legacy API (:3001) and web dev server (:5173, proxies /api) together
	@trap 'kill 0' EXIT; $(PNPM) exec tsx watch legacy/server.ts & $(PNPM) --filter @vtc/web dev

dev-api: ## Run the FastAPI service with reload (needs the env vars listed in README)
	uv run uvicorn vtc_api.main:app --reload --port $${API_PORT:-8000}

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

test: ## pytest (coverage: vtc_domain >= 90%, vtc_api >= 70%) and vitest
	uv run pytest --cov=vtc_domain --cov=vtc_api --cov-report=term-missing
	uv run coverage report --include='*/vtc_domain/*' --fail-under=90 --format=total
	uv run coverage report --include='*/vtc_api/*' --fail-under=70 --format=total
	$(PNPM) --filter @vtc/web test

fixtures: ## Regenerate packages/fixtures/*.json from the TS originals
	$(PNPM) exec tsx scripts/gen-fixtures.ts

fmt: ## Auto-fix lint and format Python and web files
	uv run ruff check --fix .
	uv run ruff format .
	$(PNPM) exec eslint --fix .
	$(PNPM) exec prettier --write .

# --- Docker Compose stack (infra/compose, see README "Run with Docker") ---
# STACK picks the overlay: dev (default) or enterprise, e.g. `make logs STACK=enterprise`.
STACK ?= dev
COMPOSE = docker compose -f infra/compose/compose.yml -f infra/compose/compose.$(STACK).yml \
	--env-file infra/compose/.env
CERTS := infra/compose/certs
OPENSSL ?= openssl

certs: ## Generate a self-signed dev TLS cert for the proxy (not committed)
	mkdir -p $(CERTS)
	$(OPENSSL) req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=localhost" \
		-addext "subjectAltName=DNS:localhost,IP:127.0.0.1" \
		-keyout $(CERTS)/tls.key -out $(CERTS)/tls.crt
	@# Dev key only: the proxy runs as uid 101 and must read the bind-mounted file.
	chmod 644 $(CERTS)/tls.key

up: ## Build and start base+dev stack (needs infra/compose/.env and `make certs`)
	@test -f infra/compose/.env || { echo "Missing infra/compose/.env: cp infra/compose/.env.example infra/compose/.env"; exit 1; }
	@test "$(STACK)" != dev || test -f $(CERTS)/tls.crt || { echo "Missing TLS cert: run make certs"; exit 1; }
	$(COMPOSE) up -d --build

up-enterprise: ## Build and start base+enterprise stack (needs APP_PROFILE, TLS_CERT_DIR in .env)
	@test -f infra/compose/.env || { echo "Missing infra/compose/.env: cp infra/compose/.env.example infra/compose/.env"; exit 1; }
	sh infra/compose/enterprise-preflight.sh infra/compose/.env
	$(MAKE) up STACK=enterprise

down: ## Stop the stack (named volumes are kept)
	$(COMPOSE) down

logs: ## Follow stack logs
	$(COMPOSE) logs -f

ps: ## Show stack containers and health
	$(COMPOSE) ps
