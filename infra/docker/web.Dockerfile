# Static SPA: pnpm build, then served by unprivileged nginx (uid 101, port 8080). Build context: repo root.
FROM node:24-bookworm-slim AS build
WORKDIR /repo
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @vtc/web
COPY apps/web/ apps/web/
RUN pnpm --filter @vtc/web build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY infra/compose/web.conf /etc/nginx/conf.d/default.conf
COPY --from=build /repo/apps/web/dist/ /usr/share/nginx/html/
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
