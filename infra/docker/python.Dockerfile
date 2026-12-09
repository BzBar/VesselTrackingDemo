# uv workspace image for apps/api (vtc-api) and apps/worker (vtc-worker). Build context: repo root.
#   docker build -f infra/docker/python.Dockerfile --build-arg PACKAGE=vtc-worker .
# No CMD: compose sets the command per service (T-101 api, T-201 worker).
ARG PYTHON_IMAGE=python:3.12-slim-bookworm

FROM ${PYTHON_IMAGE} AS build
ARG PACKAGE
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# Dependencies first (cached until uv.lock or a pyproject changes).
COPY pyproject.toml uv.lock ./
COPY apps/api/pyproject.toml apps/api/
COPY apps/worker/pyproject.toml apps/worker/
COPY packages/vtc_domain/pyproject.toml packages/vtc_domain/
RUN test -n "$PACKAGE" && uv sync --locked --no-dev --no-install-workspace --package "$PACKAGE"
COPY apps/api/src apps/api/src
COPY apps/worker/src apps/worker/src
COPY packages/vtc_domain/src packages/vtc_domain/src
RUN uv sync --locked --no-dev --no-editable --package "$PACKAGE"

FROM ${PYTHON_IMAGE}
# Commit SHA from CI, served by GET /api/v1/config/public; empty = package version.
ARG APP_VERSION=""
ENV APP_VERSION=${APP_VERSION}
RUN useradd --system --uid 10001 --no-create-home app
COPY --from=build /app/.venv /app/.venv
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1
WORKDIR /app
USER app
