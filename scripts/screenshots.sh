#!/usr/bin/env bash
# `make screenshots`: regenerates finpanel's own images for the README, the docs and the
# Enable Banking guide from an invented demo household, on a throwaway stack.
#   1. A compose project of its own (finpanel-demo), with its own image tags, port, env file
#      and backups folder: a running finpanel on this machine is never touched.
#   2. scripts/demo/seed.py setup: the household, as the setup wizard leaves it.
#   3. e2e/shots/guide.spec.ts: Enable Banking's guide, before any bank is connected.
#   4. scripts/demo/seed.py bank --no-confirm: the Demo Bank's accounts, twelve months of
#      entries, rules, roles, last month closed, a backup, and Google Drive shown connected
#      (invented settings: nothing is ever sent to Google).
#   5. e2e/shots/app.spec.ts: the README's screens and GIFs, dark (it confirms this month's
#      plan), Backups with Google Drive connected among them.
#   6. e2e/shots/encode.mjs: PNG -> WebP and WebM -> GIF, into docs/images/ and
#      frontend/public/guide/enable-banking/.
# Then the stack, its volumes and its images are removed. Needs Docker, pnpm (with the
# frontend's dependencies and Playwright's Chromium installed) and ffmpeg.
# The months follow the day it runs, so every run changes every image: run it on purpose.
# A failed run keeps what it captured in frontend/e2e/shots/.out (and Playwright's traces in
# frontend/test-results/shots); a run that succeeds removes it.
set -euo pipefail
cd "$(dirname "$0")/.."

FFMPEG="${FFMPEG:-$(command -v ffmpeg || true)}"
if [ -z "$FFMPEG" ]; then
  echo "screenshots: ffmpeg is needed for the GIFs (brew install ffmpeg, apt install ffmpeg)" >&2
  exit 1
fi
export FFMPEG

export FINPANEL_HTTP_PORT="${FINPANEL_DEMO_PORT:-8082}"
export FINPANEL_IMAGE_PREFIX=finpanel-demo

# One run at a time: a second would `down -v` the first one's stack, which shares the project
# name. The lock is taken before anything is built (mkdir is atomic, on macOS and Linux alike)
# and only the run that made it removes it; the container check below catches a demo stack
# started by hand.
LOCK="${TMPDIR:-/tmp}"
LOCK="${LOCK%/}/finpanel-screenshots.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "screenshots: another make screenshots is running (it holds $LOCK)." >&2
  echo "If none is, a run was killed before it could clean up: rmdir \"$LOCK\" and try again." >&2
  exit 1
fi
trap 'rmdir "$LOCK"' EXIT

# Before anything is built or torn down.
if [ -n "$(docker ps -q --filter label=com.docker.compose.project=finpanel-demo)" ]; then
  echo "screenshots: a finpanel-demo stack is already running (another make screenshots?)." >&2
  echo "Wait for it to finish, or stop it with: docker compose -p finpanel-demo down -v" >&2
  exit 1
fi
if (exec 3<>"/dev/tcp/127.0.0.1/$FINPANEL_HTTP_PORT") 2>/dev/null; then
  echo "screenshots: port $FINPANEL_HTTP_PORT is taken. Free it, or pick another with FINPANEL_DEMO_PORT=<port>." >&2
  exit 1
fi

WORK=$(mktemp -d "${TMPDIR:-/tmp}/finpanel-demo.XXXXXX")
export FINPANEL_ENV_FILE="$WORK/demo.env"
export FINPANEL_BACKUP_DIR="$WORK/backups"
mkdir -p "$FINPANEL_BACKUP_DIR"
# The worker writes the demo's one backup here; on Linux it runs as another user.
chmod a+rwx "$FINPANEL_BACKUP_DIR"
compose() { docker compose -p finpanel-demo --env-file "$FINPANEL_ENV_FILE" "$@"; }

finished=0
cleanup() {
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$FINPANEL_IMAGE_PREFIX-api" "$FINPANEL_IMAGE_PREFIX-web" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  if [ "$finished" -eq 1 ]; then
    rm -rf frontend/e2e/shots/.out
  elif [ -d frontend/e2e/shots/.out ]; then
    echo "screenshots: failed. What it captured is kept in frontend/e2e/shots/.out" >&2
  fi
  rmdir "$LOCK"
}
trap cleanup EXIT

rm -rf frontend/e2e/shots/.out

{
  while IFS= read -r line; do
    case "$line" in
      FINPANEL_ENV=*) echo "FINPANEL_ENV=development" ;;
      POSTGRES_PASSWORD=*) echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)" ;;
      # Only the redirect URL the guide shows is built from it: the docs' example address.
      FINPANEL_PUBLIC_URL=*) echo "FINPANEL_PUBLIC_URL=https://finpanel.example.com" ;;
      *) echo "$line" ;;
    esac
  done < .env.example
  # One browser drives every page in a few minutes: the default per-IP limits would 429.
  echo "FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE=1000"
  echo "FINPANEL_RATE_LIMIT_API_PER_MINUTE=3000"
  # seed.py claims the instance with this token (DEMO_TOKEN there).
  echo "FINPANEL_BOOTSTRAP_TOKEN=demo-setup-token"
} > "$FINPANEL_ENV_FILE"

# A fresh database every run (after the env file exists: compose needs it to read the project).
compose down -v --remove-orphans >/dev/null 2>&1 || true
compose up -d --build

ready=0
for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:$FINPANEL_HTTP_PORT/api/v1/ready" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  echo "screenshots: the api never became ready" >&2
  compose logs api >&2 || true
  exit 1
fi

seed() { compose exec -T -e DEMO_TOTP_SECRET api python - "$@" < scripts/demo/seed.py; }
shots() {
  (
    cd frontend
    E2E_BASE_URL="http://localhost:$FINPANEL_HTTP_PORT" \
      pnpm exec playwright test -c playwright.shots.config.ts "$@"
  )
}

# setup's last line is the demo's authenticator secret (two-factor is for everyone): seed.py's
# `bank` and e2e/shots sign in with codes made from it.
setup_out=$(seed setup)
printf '%s\n' "$setup_out" | grep -v '^DEMO_TOTP_SECRET='
DEMO_TOTP_SECRET=$(printf '%s\n' "$setup_out" | sed -n 's/^DEMO_TOTP_SECRET=//p')
if [ -z "$DEMO_TOTP_SECRET" ]; then
  echo "screenshots: seed.py setup printed no DEMO_TOTP_SECRET" >&2
  exit 1
fi
export DEMO_TOTP_SECRET
shots guide.spec.ts
seed bank --no-confirm
shots app.spec.ts
node frontend/e2e/shots/encode.mjs
finished=1
