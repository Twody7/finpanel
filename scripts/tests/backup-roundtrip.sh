#!/usr/bin/env bash
# Round-trip test for the containerised backup and restore (deploy/backup, the `backup` and
# `restore` compose services).
#
# Proves byte-format compatibility in both directions with the host scripts finpanel shipped
# before (kept verbatim in scripts/tests/legacy/): a legacy backup restores with the new
# restore, and a new backup restores with the legacy restore.sh - for both key sources, the
# key finpanel generates on the key-data volume and FINPANEL_MASTER_KEY from the env file.
# Also checks that a tampered, unauthenticated or wrong-key file never reaches psql, that the
# key shows up in neither `docker inspect`, the logs nor the image history, and that backups
# land owned by the host user and not readable by anyone else.
#
# Everything runs in its own throwaway compose project (own env file, volumes and backups
# folder, invented data only) and is torn down on exit. Needs Docker, bash and OpenSSL on the
# host - only because the legacy scripts it compares against ran on the host.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)

project="finpanel-backuptest-$(openssl rand -hex 4)"
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/finpanel-backuptest.XXXXXX")
sandbox=$(cd "$sandbox" && pwd -P)
backups="$sandbox/backups"
env_file="$sandbox/.env"
pg_user=finpanel
pg_db=finpanel

compose() {
  docker compose -p "$project" --project-directory "$root" -f "$root/docker-compose.yml" \
    --env-file "$env_file" "$@"
}

cleanup() {
  status=$?
  docker rm -f "$project-leakcheck" >/dev/null 2>&1 || true
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume rm "$project-owner" >/dev/null 2>&1 || true
  rm -rf "$sandbox"
  exit "$status"
}
trap cleanup EXIT

ok() { printf 'ok    %s\n' "$1"; }
fail() {
  printf 'FAIL  %s\n' "$1" >&2
  exit 1
}

# --- throwaway stack -----------------------------------------------------------------------
{
  while IFS= read -r line; do
    case "$line" in
      FINPANEL_ENV=*) echo "FINPANEL_ENV=development" ;;
      POSTGRES_PASSWORD=*) echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)" ;;
      FINPANEL_PUBLIC_URL=*) echo "FINPANEL_PUBLIC_URL=http://localhost:8080" ;;
      *) echo "$line" ;;
    esac
  done <"$root/.env.example"
} >"$env_file"
mkdir "$backups"
# The api/worker env_file and the backups bind mount both point into the sandbox.
export FINPANEL_ENV_FILE="$env_file" FINPANEL_BACKUP_DIR="$backups"

# The legacy scripts `cd` to their parent folder, `source .env` there and run plain
# `docker compose exec`; give them a copy of the repo layout inside the sandbox, aimed at the
# throwaway project. Their backups/ is the same folder the new services mount.
mkdir "$sandbox/scripts"
cp "$root/scripts/tests/legacy/backup.sh" "$root/scripts/tests/legacy/restore.sh" "$sandbox/scripts/"
cp "$root/docker-compose.yml" "$sandbox/"
legacy() { (cd "$sandbox" && COMPOSE_PROJECT_NAME="$project" bash "scripts/$1.sh" "${@:2}"); }

psql_db() { compose exec -T db psql -XAtq -v ON_ERROR_STOP=1 -U "$pg_user" -d "$pg_db" "$@"; }
# One line that changes if any probe row, the number of tables or the schema version does.
fingerprint() {
  psql_db -c "SELECT md5((SELECT string_agg(id || '|' || label || '|' || amount, ';' ORDER BY id)
    FROM backup_probe) || '#' || (SELECT count(*) FROM pg_tables WHERE schemaname = 'public')
    || '#' || (SELECT version_num FROM alembic_version))"
}
mutate() { psql_db -c "INSERT INTO backup_probe VALUES (99, 'not in any backup', 1)"; }
empty_db() {
  psql_db -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION pg_database_owner;
    GRANT USAGE ON SCHEMA public TO PUBLIC;" 2>/dev/null
}
# Rename the one fresh finpanel-*.sql.enc pair so later backups never collide on the second.
take() {
  local made
  made=$(cd "$backups" && ls finpanel-*.sql.enc)
  [ "$(printf '%s\n' "$made" | wc -l | tr -d ' ')" = 1 ] || fail "expected one new backup, got: $made"
  mv "$backups/$made" "$backups/$1.sql.enc"
  mv "$backups/$made.hmac" "$backups/$1.sql.enc.hmac"
}
mode_of() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
owner_of() { stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"; }
sidecar_ok() { grep -Eq '^[0-9a-f]{64}$' "$1" && [ "$(wc -l <"$1" | tr -d ' ')" = 1 ]; }
derive() { printf '%s' "$1" | openssl dgst -sha256 -r | cut -c1-64; }
# Runs a restore that must be refused, and checks it said why and left the database alone.
refused() {
  local label=$1 why=$2 before out
  shift 2
  before=$(fingerprint)
  if out=$(compose run --rm -T restore "$@" 2>&1); then fail "$label: restore went ahead"; fi
  printf '%s' "$out" | grep -q "$why" || fail "$label: unexpected message: $out"
  [ "$(fingerprint)" = "$before" ] || fail "$label: the database changed"
  ok "$label"
}

compose config --services | grep -qx backup && fail "backup must not start with docker compose up"
compose config --services | grep -qx restore && fail "restore must not start with docker compose up"
ok "backup and restore stay out of a plain docker compose up"

compose up -d --build --wait db api >/dev/null
psql_db >/dev/null <<'SQL'
CREATE TABLE backup_probe (id int PRIMARY KEY, label text NOT NULL, amount numeric(18, 4) NOT NULL);
INSERT INTO backup_probe VALUES
  (1, 'Invented grocer — café', -42.1000),
  (2, 'Invented salary ç/ã', 1500.0000),
  (3, 'quote '' tab	end', 0.0001);
SQL
expected=$(fingerprint)
generated_key=$(compose exec -T api cat /data/master.key | tr -d '\n')
[ -n "$generated_key" ] || fail "the api did not generate a key"

# --- 1. the generated key on the key-data volume -------------------------------------------
legacy backup >/dev/null
take legacy-generated
compose run --rm -T --build backup
take new-generated
sidecar_ok "$backups/new-generated.sql.enc.hmac" || fail "sidecar format"
ok "new backup wrote a 64-hex-digit HMAC sidecar like the legacy one"
[ "$(owner_of "$backups/new-generated.sql.enc")" = "$(id -u)" ] || fail "backup not owned by the host user"
[ "$(owner_of "$backups/new-generated.sql.enc.hmac")" = "$(id -u)" ] || fail "sidecar not owned by the host user"
[ -r "$backups/new-generated.sql.enc" ] || fail "backup not readable by the host user"
for f in new-generated.sql.enc new-generated.sql.enc.hmac; do
  [ "$(mode_of "$backups/$f")" = 600 ] || fail "$f has mode $(mode_of "$backups/$f"), want 600"
done
ok "new backup files belong to the host user, mode 600"

# /ready queries the database, which leaves a connection in the api's pool (as the worker's
# polling does in a real deployment).
compose exec -T api python -c \
  "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/ready')"
refused "restore refuses while the api is connected" "stop the api" --replace legacy-generated.sql.enc
compose stop api >/dev/null
refused "restore refuses a database that is not empty without --replace" "not empty" legacy-generated.sql.enc

cp "$backups/legacy-generated.sql.enc" "$backups/tampered.sql.enc"
cp "$backups/legacy-generated.sql.enc.hmac" "$backups/tampered.sql.enc.hmac"
printf 'X' | dd of="$backups/tampered.sql.enc" bs=1 seek=200 conv=notrunc 2>/dev/null
refused "restore refuses a tampered backup before psql" "HMAC mismatch" --replace tampered.sql.enc
cp "$backups/legacy-generated.sql.enc" "$backups/unsigned.sql.enc"
refused "restore refuses a backup without its .hmac" "missing" --replace unsigned.sql.enc

mutate
compose run --rm -T restore --replace 'backups\legacy-generated.sql.enc' >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "legacy backup -> new restore (generated key)"
ok "legacy backup restores with the new restore (generated key, Windows-style path)"

compose start api >/dev/null # the legacy scripts read the generated key from the running api
empty_db
legacy restore "$backups/new-generated.sql.enc" >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "new backup -> legacy restore (generated key)"
ok "new backup restores with the legacy restore.sh (generated key)"
compose stop api >/dev/null

# --- 2. FINPANEL_MASTER_KEY from the env file ----------------------------------------------
env_key=$(openssl rand -base64 32)
echo "FINPANEL_MASTER_KEY=$env_key" >>"$env_file"
legacy backup >/dev/null
take legacy-env
compose run --rm -T backup >/dev/null
take new-env

mutate
compose run --rm -T restore --replace backups/legacy-env.sql.enc >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "legacy backup -> new restore (env key)"
ok "legacy backup restores with the new restore (env key)"

empty_db
legacy restore "$backups/new-env.sql.enc" >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "new backup -> legacy restore (env key)"
ok "new backup restores with the legacy restore.sh (env key)"

# A brand-new database volume, as on a new machine: no --replace needed.
compose rm -sf db >/dev/null 2>&1
docker volume rm "${project}_db-data" >/dev/null
compose run --rm -T restore new-env.sql.enc >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "new backup -> new restore (env key, fresh database)"
ok "new backup restores with the new restore into a fresh database (env key)"
refused "restore refuses a backup made under another key" "HMAC mismatch" --replace new-generated.sql.enc

# --- 3. ownership on a Linux filesystem ----------------------------------------------------
# Docker Desktop maps bind-mount ownership itself; a Linux host does not, so the container
# hands new files to the owner of the backups folder. A named volume owned by another uid
# shows that on any host.
docker volume create "$project-owner" >/dev/null
docker run --rm --entrypoint sh -v "$project-owner:/b" finpanel-backup -c 'chown 4321:4321 /b'
compose run --rm -T -v "$project-owner:/backups" backup >/dev/null
owned=$(docker run --rm --entrypoint sh -v "$project-owner:/b" finpanel-backup \
  -c 'stat -c "%u:%g %a" /b/finpanel-*')
docker volume rm "$project-owner" >/dev/null
[ "$owned" = "$(printf '4321:4321 600\n4321:4321 600')" ] || fail "ownership on Linux: $owned"
ok "on a Linux filesystem, new backups go to the backups folder's owner, mode 600"

# --- 4. the key leaks nowhere ---------------------------------------------------------------
compose run -T --name "$project-leakcheck" backup >/dev/null
take leakcheck
leaks=$(
  docker inspect "$project-leakcheck"
  docker logs "$project-leakcheck" 2>&1
  docker history --no-trunc finpanel-backup
  docker image inspect finpanel-backup
)
for secret in "$env_key" "$(derive "$env_key")" "$generated_key" "$(derive "$generated_key")"; do
  if printf '%s' "$leaks" | grep -qF -- "$secret"; then fail "a key shows in inspect/logs/history"; fi
done
ok "neither key nor backup password shows in docker inspect, logs or image history"

echo "backup round-trip ok"
