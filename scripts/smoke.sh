#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Never touch a developer's real .env: generate a throwaway .env.smoke instead and point
# every compose invocation (interpolation source via --env-file, and the api/worker
# services' env_file: via FINPANEL_ENV_FILE) at it.
export FINPANEL_ENV_FILE=.env.smoke
# Own compose project and host port: never touch a developer's running `docker compose up` stack
# (which shares the default project name and port 8080).
export FINPANEL_HTTP_PORT="${FINPANEL_HTTP_PORT:-8082}"
compose() { docker compose -p finpanel-smoke --env-file .env.smoke "$@"; }
# Own image tags too: a build here must never retag the finpanel-* images a real stack runs.
export FINPANEL_IMAGE_PREFIX=finpanel-smoke
# The worker mounts a backups folder: a throwaway one, never the checkout's own.
FINPANEL_BACKUP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/finpanel-smoke-backups.XXXXXX")
export FINPANEL_BACKUP_DIR

cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$FINPANEL_IMAGE_PREFIX-api" "$FINPANEL_IMAGE_PREFIX-web" >/dev/null 2>&1 || true
  rm -f .env.smoke
  rm -rf "$FINPANEL_BACKUP_DIR"
}
trap cleanup EXIT

# Build .env.smoke from .env.example, overriding the values smoke needs, without relying
# on GNU-only `sed -i` semantics (macOS's BSD sed requires a suffix argument).
{
  while IFS= read -r line; do
    case "$line" in
      FINPANEL_ENV=*) echo "FINPANEL_ENV=development" ;;
      POSTGRES_PASSWORD=*) echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)" ;;
      FINPANEL_PUBLIC_URL=*) echo "FINPANEL_PUBLIC_URL=http://localhost:${FINPANEL_HTTP_PORT:-8080}" ;;
      *) echo "$line" ;;
    esac
  done < .env.example
} > .env.smoke

compose up -d --build

ready=0
for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:${FINPANEL_HTTP_PORT:-8080}/api/v1/ready" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done

if [ "$ready" -ne 1 ]; then
  echo "smoke failed: api never became ready" >&2
  compose logs api >&2 || true
  exit 1
fi

curl -fsS -D - "http://localhost:${FINPANEL_HTTP_PORT:-8080}/api/v1/health" -o /dev/null \
  | grep -i "content-security-policy" >/dev/null \
  || { echo "smoke failed: missing CSP header on /api/v1/health" >&2; exit 1; }

curl -fsS -D - "http://localhost:${FINPANEL_HTTP_PORT:-8080}/" -o /dev/null \
  | grep -i "content-security-policy" >/dev/null \
  || { echo "smoke failed: missing CSP header on the SPA" >&2; exit 1; }

curl -fsS "http://localhost:${FINPANEL_HTTP_PORT:-8080}/api/v1/setup/status" \
  | grep -q '"needs_bootstrap":true' \
  || { echo "smoke failed: unexpected setup/status body" >&2; exit 1; }

curl -fsS "http://localhost:${FINPANEL_HTTP_PORT:-8080}/" \
  | grep -q '<div id="root">' \
  || { echo "smoke failed: unexpected index.html body" >&2; exit 1; }

echo "smoke ok"
