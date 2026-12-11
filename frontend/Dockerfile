FROM node:22.23.5-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS builder
RUN corepack enable && corepack prepare pnpm@9 --activate
WORKDIR /app
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ .
RUN pnpm build

FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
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
