#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Never touch a developer's real .env: generate a throwaway .env.e2e instead and point
# every compose invocation (interpolation source via --env-file, and the api/worker
# services' env_file: via FINPANEL_ENV_FILE) at it.
export FINPANEL_ENV_FILE=.env.e2e
# Own compose project and host port: never touch a developer's running `docker compose up` stack
# (which shares the default project name and port 8080).
export FINPANEL_HTTP_PORT="${FINPANEL_HTTP_PORT:-8081}"
compose() { docker compose -p finpanel-e2e --env-file .env.e2e "$@"; }
# Own image tags too: a build here must never retag the finpanel-* images a real stack runs.
export FINPANEL_IMAGE_PREFIX=finpanel-e2e
# The worker mounts a backups folder: a throwaway one, never the checkout's own.
FINPANEL_BACKUP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/finpanel-e2e-backups.XXXXXX")
export FINPANEL_BACKUP_DIR
# mktemp makes it 0700, ours alone. On Linux the worker writes as its own user (not ours), so
# the restore spec's safety backup couldn't even look into it; Docker Desktop hides this. The
# folder is a throwaway: open it to everyone rather than set up FINPANEL_BACKUP_GID, which
# scripts/tests/backup-roundtrip.sh already proves.
chmod 0777 "$FINPANEL_BACKUP_DIR"

cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$FINPANEL_IMAGE_PREFIX-api" "$FINPANEL_IMAGE_PREFIX-web" >/dev/null 2>&1 || true
  docker image rm "$FINPANEL_IMAGE_PREFIX-backup" >/dev/null 2>&1 || true
  rm -f .env.e2e
  rm -rf "$FINPANEL_BACKUP_DIR"
}
trap cleanup EXIT

# Fresh database for every run: start from a clean slate before bringing the stack up.
compose down -v --remove-orphans >/dev/null 2>&1 || true

# Build .env.e2e from .env.example, overriding the values e2e needs, without relying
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
  # The default /api/v1/auth/* rate limit (10/min per IP) is sized for a single browser
  # driving the app by hand; this spec drives two devices through bootstrap, TOTP enrolment,
  # a second login and a session revoke well within a minute, which legitimately crosses that
  # threshold. Raise it for this throwaway stack only - never touches the real default.
  echo "FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE=1000"
  # Likewise the catch-all (300/min per IP): the whole suite is one browser on one IP and its
  # page loads alone now come close to that, so a slow run would see 429s mid-spec.
  echo "FINPANEL_RATE_LIMIT_API_PER_MINUTE=3000"
  # A known setup token so the Playwright spec can enter it (the api would otherwise mint one
  # and print it in its log).
  echo "FINPANEL_BOOTSTRAP_TOKEN=e2e-setup-token"
} > .env.e2e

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
  echo "e2e failed: api never became ready" >&2
  compose logs api >&2 || true
  exit 1
fi

(
  cd frontend
  E2E_BASE_URL="http://localhost:${FINPANEL_HTTP_PORT:-8080}" pnpm exec playwright test
)

# The fresh-install restore (e2e/restore.spec.ts): back up the instance the specs above built,
# remove its login as `reset-account` would, then restore it through the setup page. The api
# restarts on its own (restart: unless-stopped) with the restored database. reset-account keeps
# the household, so the restore takes a safety backup first. The glob takes the CLI's own file
# (finpanel-<date>-<time>), never a worker's finpanel-auto-* or finpanel-manual-* one.
compose run --rm --build backup
backup_file=$(ls -t "$FINPANEL_BACKUP_DIR"/finpanel-[0-9]*.sql.enc | head -n 1)
compose exec -T api python -m finpanel.cli reset-account --yes >/dev/null
restore_key=$(compose exec -T api cat /data/master.key | tr -d '\r\n')
if ! (
  cd frontend
  E2E_BASE_URL="http://localhost:${FINPANEL_HTTP_PORT:-8080}" \
    E2E_RESTORE_BACKUP="$backup_file" E2E_RESTORE_KEY="$restore_key" \
    pnpm exec playwright test --project restore
); then
  # What the restore did, for a run nobody can watch (CI): the api's and the worker's last
  # lines and the backups folder the safety backup goes to.
  echo "e2e failed: the restore spec; the api and worker said:" >&2
  compose logs --no-color --tail 150 api worker >&2 || true
  ls -la "$FINPANEL_BACKUP_DIR" >&2 || true
  exit 1
fi

# reset-account kept the household, so the restore must have saved it first: a safety backup
# in the worker's backups folder (its .sql.enc is renamed into place after its .hmac).
if ! ls "$FINPANEL_BACKUP_DIR"/finpanel-manual-*.sql.enc; then
  echo "e2e failed: the restore took no safety backup of the household reset-account kept" >&2
  exit 1
fi
