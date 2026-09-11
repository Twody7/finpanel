FROM node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32 AS builder
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ .
RUN pnpm build

FROM nginxinc/nginx-unprivileged:1.29-alpine@sha256:0c79d56aee561a1d81c63f00eee5fb5fe29279560cdc55e91425133104c7fbe6
# The upstream image lags the alpine package feeds by weeks; pull the fixed packages in so the
# published image carries no known-fixed CVEs (trivy gates the build on HIGH/CRITICAL).
USER root
RUN apk upgrade --no-cache
USER 101
COPY --from=builder /app/dist /usr/share/nginx/html
# The image renders /etc/nginx/templates/*.template with envsubst at start-up (only for
# variables that exist in the environment, so nginx's own $variables are left alone).
COPY deploy/nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY deploy/nginx/security-headers.inc /etc/nginx/security-headers.inc
EXPOSE 8080
