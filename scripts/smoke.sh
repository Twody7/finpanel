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
  if [ -n "${body_dir:-}" ]; then rm -rf "$body_dir"; fi
  if [ -n "${legal_dir:-}" ]; then rm -rf "$legal_dir"; fi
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

# The privacy policy and terms (deploy/nginx/default.conf.template, `location ^~ /legal/`):
# public pages Enable Banking's form links to. Fetched with no cookie at all, they must be the
# generated files byte for byte (frontend/public/legal/, which src/docsgen/drift.test.ts and CI
# keep in step with the app's copy), as HTML, with the full set of security headers, which a
# location's own add_header would otherwise drop. A name with no page is a 404, not the SPA.
web="http://localhost:${FINPANEL_HTTP_PORT:-8080}"
legal_dir="$(mktemp -d)"
for page in privacy terms; do
  for path in "/legal/$page" "/legal/$page.html"; do
    curl -fsS -D "$legal_dir/headers" -o "$legal_dir/body" "$web$path" \
      || { echo "smoke failed: $path did not load without a session" >&2; exit 1; }
    cmp -s "$legal_dir/body" "frontend/public/legal/$page.html" \
      || { echo "smoke failed: $path is not frontend/public/legal/$page.html" >&2; exit 1; }
    grep -qi '^content-type: text/html' "$legal_dir/headers" \
      || { echo "smoke failed: $path is not served as text/html" >&2; exit 1; }
    for header in content-security-policy strict-transport-security x-content-type-options \
      referrer-policy permissions-policy cross-origin-opener-policy cross-origin-resource-policy; do
      grep -qi "^$header:" "$legal_dir/headers" \
        || { echo "smoke failed: $path has no $header header" >&2; exit 1; }
    done
  done
done
curl -fsS -D "$legal_dir/headers" -o /dev/null "$web/legal/legal.css" \
  && grep -qi '^content-type: text/css' "$legal_dir/headers" \
  || { echo "smoke failed: /legal/legal.css is not served as text/css" >&2; exit 1; }
[ "$(curl -sS -o /dev/null -w '%{http_code}' "$web/legal/nope")" = "404" ] \
  || { echo "smoke failed: an unknown /legal/ page is not a 404" >&2; exit 1; }
# /legal itself is no page: a 404 with the security headers, never the SPA's shell.
[ "$(curl -sS -D "$legal_dir/headers" -o "$legal_dir/body" -w '%{http_code}' "$web/legal")" = "404" ] \
  || { echo "smoke failed: /legal is not a 404" >&2; exit 1; }
grep -qi '^content-security-policy:' "$legal_dir/headers" \
  || { echo "smoke failed: /legal's 404 has no content-security-policy header" >&2; exit 1; }
! grep -q 'id="root"' "$legal_dir/body" \
  || { echo "smoke failed: /legal serves the SPA's shell" >&2; exit 1; }
rm -rf "$legal_dir"

curl -fsS "http://localhost:${FINPANEL_HTTP_PORT:-8080}/api/v1/setup/status" \
  | grep -q '"needs_bootstrap":true' \
  || { echo "smoke failed: unexpected setup/status body" >&2; exit 1; }

curl -fsS "http://localhost:${FINPANEL_HTTP_PORT:-8080}/" \
  | grep -q '<div id="root">' \
  || { echo "smoke failed: unexpected index.html body" >&2; exit 1; }

# Request body limits (deploy/nginx/default.conf.template): 1m on every route but the import
# previews and the broker import's commit: the spreadsheet's and XTB's previews take up to 6m,
# DEGIRO's two files 11m, the commit 2m. Sent unauthenticated on purpose: nginx decides before
# the API, so a 401 means "nginx let it through" and a 413 means nginx refused it. The 5.5 MB
# file is over the importers' 5 MiB limit but under nginx's 6m, so the API still answers it in
# plain words.
body_dir="$(mktemp -d)"
head -c 5500000 /dev/zero > "$body_dir/5m5.xlsx"
head -c 7000000 /dev/zero > "$body_dir/7m.xlsx"
head -c 2000000 /dev/zero > "$body_dir/2m.xlsx"
head -c 3000000 /dev/zero > "$body_dir/3m.xlsx"
# The commit's under-the-limit body must be JSON: the API rejects malformed JSON (422) before
# it looks at the session, and the 401 is what says nginx let the body through.
{ printf '{"pad":"'; head -c 1999980 /dev/zero | tr '\0' 'a'; printf '"}'; } > "$body_dir/2m.json"
api="http://localhost:${FINPANEL_HTTP_PORT:-8080}/api/v1"
# A curl error (nginx closing on an oversized body) still prints the smoke message, with 000.
status() { curl -sS -o /dev/null -w '%{http_code}' "$@" || true; }
expect_status() {
  local want="$1" what="$2"; shift 2
  local got; got="$(status "$@")"
  [ "$got" = "$want" ] || { echo "smoke failed: $what got HTTP $got, want $want" >&2; exit 1; }
}
expect_status 401 "a 5.5 MB import preview" -F "file=@$body_dir/5m5.xlsx" "$api/expenses/import/preview"
expect_status 413 "a 7 MB import preview" -F "file=@$body_dir/7m.xlsx" "$api/expenses/import/preview"
expect_status 413 "a 2 MB body on another route" \
  -H 'Content-Type: application/json' --data-binary "@$body_dir/2m.xlsx" "$api/accounts"
expect_status 413 "a 2 MB body under the preview path" -F "file=@$body_dir/2m.xlsx" "$api/expenses/import/preview/x"
# A broker import's previews: XTB's one file up to 6m, DEGIRO's two up to 11m.
expect_status 401 "a 5.5 MB XTB import preview" -F "file=@$body_dir/5m5.xlsx" \
  "$api/investments/imports/xtb/preview"
expect_status 413 "a 7 MB XTB import preview" -F "file=@$body_dir/7m.xlsx" \
  "$api/investments/imports/xtb/preview"
expect_status 401 "two 5.5 MB DEGIRO files" -F "portfolio=@$body_dir/5m5.xlsx" \
  -F "transactions=@$body_dir/5m5.xlsx" "$api/investments/imports/degiro/preview"
expect_status 413 "two 7 MB DEGIRO files" -F "portfolio=@$body_dir/7m.xlsx" \
  -F "transactions=@$body_dir/7m.xlsx" "$api/investments/imports/degiro/preview"
# Its commit is JSON up to about 1.4 MB (backend/tests/core/test_nginx.py): 2m.
expect_status 401 "a 2 MB import commit" \
  -H 'Content-Type: application/json' --data-binary "@$body_dir/2m.json" "$api/investments/imports/commit"
expect_status 413 "a 3 MB import commit" \
  -H 'Content-Type: application/json' --data-binary "@$body_dir/3m.xlsx" "$api/investments/imports/commit"
# The restore routes take up to 210m, but their senders are checked before a byte of the body
# is read (backend/src/finpanel/modules/backup/guard.py): a 20 MB backup with no session, or no
# setup token, is the api's 401 or 403 (not nginx's 413), with every security header. Over 210m
# is nginx's 413. One request per route: /setup/restore allows 5 an hour per address.
head -c 20000000 /dev/zero > "$body_dir/20m.sql.enc"
head -c 64 /dev/zero > "$body_dir/20m.sql.enc.hmac"
head -c 221000000 /dev/zero > "$body_dir/211m.sql.enc"
restore_form=(-F "backup=@$body_dir/20m.sql.enc" -F "sidecar=@$body_dir/20m.sql.enc.hmac" -F "key=x")
for want_path in "401 backup/restore" "403 setup/restore"; do
  want="${want_path%% *}"; path="${want_path#* }"
  got="$(status -D "$body_dir/headers" "${restore_form[@]}" "$api/$path")"
  [ "$got" = "$want" ] \
    || { echo "smoke failed: a 20 MB restore without credentials to /$path got HTTP $got, want $want" >&2; exit 1; }
  for header in content-security-policy strict-transport-security x-content-type-options \
    referrer-policy permissions-policy; do
    grep -qi "^$header:" "$body_dir/headers" \
      || { echo "smoke failed: /$path's $got has no $header header" >&2; exit 1; }
  done
done
expect_status 413 "a 211 MB restore" -F "backup=@$body_dir/211m.sql.enc" "$api/backup/restore"
rm -f "$body_dir/211m.sql.enc" "$body_dir/20m.sql.enc"

weblog="$(compose logs --no-color web)"
grep -q 'declared_len=7000' <<<"$weblog" \
  || { echo "smoke failed: nginx access log has no declared_len for the 7 MB upload" >&2; exit 1; }

echo "smoke ok"
