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
# land owned by the host user and not readable by anyone else. It does the same for the
# automatic backups the worker writes (`backup.run`): both restores read them, for both key
# sources, the api never sees the backups folder, and on Linux the worker's files land
# readable by the host user through the folder's group. The worker's pg_dump must also be the
# db server's PostgreSQL minor version, which the restore image's psql shares.
#
# The api, the worker and the backup tool log in as finpanel's own database role, which is no
# superuser (db-init makes it): checked here, with a backup from before that role (its tables
# the superuser's) restoring into it, crafted backups that try a shell or COPY ... TO PROGRAM
# refused, and an install from before switching on its next `docker compose up`.
#
# Everything runs in its own throwaway compose project (own env file, volumes and backups
# folder, invented data only) and is torn down on exit. Needs Docker, bash and OpenSSL on the
# host - only because the legacy scripts it compares against ran on the host.
set -Eeuo pipefail
# set -e alone exits without a word when a command that prints nothing fails (a test, a
# grep -q). Remember the last command that failed, so cleanup can name it.
failed_at=
trap 'failed_at="exit $? at line $LINENO: $BASH_COMMAND"' ERR
root=$(cd "$(dirname "$0")/../.." && pwd)

project="finpanel-backuptest-$(openssl rand -hex 4)"
# Own image tags, removed on exit: a build here must never retag the finpanel-* images a real
# stack on the same Docker runs.
export FINPANEL_IMAGE_PREFIX="$project"
backup_image="$project-backup"
sandbox=$(mktemp -d "${TMPDIR:-/tmp}/finpanel-backuptest.XXXXXX")
sandbox=$(cd "$sandbox" && pwd -P)
backups="$sandbox/backups"
env_file="$sandbox/.env"
pg_user=finpanel
pg_db=finpanel
# finpanel's own role (docker-compose.yml's x-app-database-url), the owner of every table.
app_user=finpanel_app

compose() {
  docker compose -p "$project" --project-directory "$root" -f "$root/docker-compose.yml" \
    --env-file "$env_file" "$@"
}

cleanup() {
  status=$?
  if [ "$status" != 0 ]; then
    if [ -n "$failed_at" ]; then printf 'FAIL  %s\n' "$failed_at" >&2; fi
    # What the containers said: on a CI runner, nobody can look afterwards.
    compose ps -a >&2 2>/dev/null || true
    compose logs --no-color --tail 40 >&2 2>/dev/null || true
  fi
  docker rm -f "$project-leakcheck" >/dev/null 2>&1 || true
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  docker volume rm "$project-owner" >/dev/null 2>&1 || true
  docker image rm "$project-api" "$project-backup" >/dev/null 2>&1 || true
  rm -rf "$sandbox"
  exit "$status"
}
trap cleanup EXIT

ok() { printf 'ok    %s\n' "$1"; }
fail() {
  failed_at=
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
# The worker writes automatic backups as its own user. Docker Desktop maps that to the host
# user; a Linux host hands the worker the folder's group and group read, write and search
# on it, as docs/guides/backups.md ("On Linux") tells people to.
export FINPANEL_BACKUP_GID
FINPANEL_BACKUP_GID=$(id -g)
# g+rwx, not g+w alone: under a umask of 077 mkdir makes it 0700, and g+w then leaves the
# worker a folder it can't even look into.
chmod g+rwx "$backups"

# The legacy scripts `cd` to their parent folder, `source .env` there and run plain
# `docker compose exec`; give them a copy of the repo layout inside the sandbox, aimed at the
# throwaway project. Their backups/ is the same folder the new services mount.
mkdir "$sandbox/scripts"
cp "$root/scripts/tests/legacy/backup.sh" "$root/scripts/tests/legacy/restore.sh" "$sandbox/scripts/"
cp "$root/docker-compose.yml" "$sandbox/"
legacy() { (cd "$sandbox" && COMPOSE_PROJECT_NAME="$project" bash "scripts/$1.sh" "${@:2}"); }

# As finpanel's own role, which owns every table, as the api does; psql_super as the superuser.
psql_db() { compose exec -T db psql -XAtq -v ON_ERROR_STOP=1 -U "$app_user" -d "$pg_db" "$@"; }
psql_super() { compose exec -T db psql -XAtq -v ON_ERROR_STOP=1 -U "$pg_user" -d "$pg_db" "$@"; }
# Every relation, function and type in public, and the database, that finpanel's role doesn't own.
not_the_apps() {
  psql_super -c "SELECT count(*) FROM (
    SELECT relowner AS o FROM pg_class WHERE relnamespace = 'public'::regnamespace
    UNION ALL SELECT proowner FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    UNION ALL SELECT typowner FROM pg_type WHERE typnamespace = 'public'::regnamespace
    UNION ALL SELECT datdba FROM pg_database WHERE datname = current_database()) x
    WHERE pg_get_userbyid(o) <> '$app_user'"
}
# Who the api's sessions log in as, "<role>:<superuser>": /ready queries the database, which
# leaves its connection in pg_stat_activity.
api_logs_in_as() {
  compose exec -T api python -c \
    "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/v1/ready')"
  psql_super -c "SELECT DISTINCT a.usename || ':' || r.rolsuper FROM pg_stat_activity a
    JOIN pg_roles r ON r.oid = a.usesysid WHERE a.datname = '$pg_db' AND a.pid <> pg_backend_pid()
    AND a.backend_type = 'client backend'"
}
# Re-encrypts SQL under the generated key with a matching .hmac: what anyone who chose the key
# can make.
craft() {
  openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "pass:$gen_pass" \
    -in "$1" -out "$backups/$2.sql.enc"
  openssl dgst -sha256 -hmac "$gen_pass" -r "$backups/$2.sql.enc" |
    cut -d' ' -f1 >"$backups/$2.sql.enc.hmac"
}
# One line that changes if any probe row, the number of tables or the schema version does.
fingerprint() {
  psql_db -c "SELECT md5((SELECT string_agg(id || '|' || label || '|' || amount || '|'
    || encode(logo, 'hex') || '|' || units, ';' ORDER BY id) FROM backup_probe)
    || '#' || (SELECT count(*) FROM pg_tables WHERE schemaname = 'public')
    || '#' || (SELECT version_num FROM alembic_version))"
}
mutate() { psql_db -c "INSERT INTO backup_probe VALUES (99, 'not in any backup', 1, '\\x01', 1)"; }
empty_db() {
  psql_db -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION pg_database_owner;
    GRANT USAGE ON SCHEMA public TO PUBLIC;" 2>/dev/null
}
# Rename the one fresh finpanel-*.sql.enc pair so later backups never collide on the second.
take() {
  local made
  made=$(cd "$backups" && ls finpanel-[0-9]*.sql.enc)
  [ "$(printf '%s\n' "$made" | wc -l | tr -d ' ')" = 1 ] || fail "expected one new backup, got: $made"
  mv "$backups/$made" "$backups/$1.sql.enc"
  mv "$backups/$made.hmac" "$backups/$1.sql.enc.hmac"
}
# Rename the one fresh automatic pair the worker wrote.
take_auto() {
  local made
  made=$(cd "$backups" && ls finpanel-auto-*.sql.enc)
  [ "$(printf '%s\n' "$made" | wc -l | tr -d ' ')" = 1 ] || fail "expected one new worker backup, got: $made"
  mv "$backups/$made" "$backups/$1.sql.enc"
  mv "$backups/$made.hmac" "$backups/$1.sql.enc.hmac"
}
group_of() { stat -c '%g' "$1" 2>/dev/null || stat -f '%g' "$1"; }
# Queues the worker's backup job the way Run now does (a queued job_run row; the worker
# polls every 10s) and prints "<status>|<error>" once it has finished.
worker_run() {
  local id state
  id=$(psql_db -c "INSERT INTO job_run (id, job_name, status, payload, metadata)
    VALUES (gen_random_uuid(), 'backup.run', 'queued', '{}', '{}') RETURNING id")
  for _ in $(seq 1 60); do
    state=$(psql_db -c "SELECT status || '|' || coalesce(error, '') FROM job_run WHERE id = '$id'")
    case ${state%%|*} in
      success | failed)
        printf '%s\n' "$state"
        return 0
        ;;
    esac
    sleep 2
  done
  printf 'timeout|the worker never finished backup run %s\n' "$id"
}
worker_backup() {
  local state
  state=$(worker_run)
  [ "${state%%|*}" = success ] || fail "worker backup: ${state#*|}"
}
no_partials() {
  local f
  for f in "$backups"/.finpanel-auto-*; do
    if [ -e "$f" ]; then fail "$1: a .partial file was left behind (${f##*/})"; fi
  done
}
# Fails if any of the given secrets shows in a container's `docker inspect` or logs.
no_leaks() {
  local container=$1 leaks secret
  shift
  [ -n "$container" ] || fail "no container to check for leaks"
  leaks=$(
    docker inspect "$container"
    docker logs "$container" 2>&1
  )
  for secret in "$@"; do
    if printf '%s' "$leaks" | grep -qF -- "$secret"; then return 1; fi
  done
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
  [ "$(fingerprint)" = "$before" ] || fail "$label: the database changed"
  printf '%s' "$out" | grep -q "$why" || fail "$label: unexpected message: $out"
  ok "$label"
}

compose config --services | grep -qx backup && fail "backup must not start with docker compose up"
compose config --services | grep -qx restore && fail "restore must not start with docker compose up"
ok "backup and restore stay out of a plain docker compose up"
compose config | grep -q 'docker.sock' && fail "no container may mount the docker socket"
ok "no container mounts the docker socket"

compose up -d --build --wait db api >/dev/null
compose run --rm -T --no-deps api test ! -e /backups || fail "the api must not see the backups folder"
ok "the api has no backups folder: only the worker mounts it"
api_roles=$(api_logs_in_as)
[ "$api_roles" = "$app_user:false" ] || fail "the api logs in as: ${api_roles:-nobody}"
psql_db -c "COPY (SELECT 1) TO PROGRAM 'true'" >/dev/null 2>&1 &&
  fail "finpanel's database role may run programs on the database server"
ok "the api logs in as $app_user, which is no superuser and can't COPY ... TO PROGRAM"
# shellcheck disable=SC2016 # expanded by the api container's shell
compose exec -T api sh -c 'test -z "${POSTGRES_PASSWORD:-}"' ||
  fail "the api's environment holds the superuser's password"
pg_password=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$env_file")
no_leaks "$(compose ps -q api)" "$pg_password" ||
  fail "the superuser's password shows in the api's inspect or logs"
[ "$(compose exec -T api stat -c '%a' /data/database.password)" = 600 ] ||
  fail "the database password file is not private"
app_password=$(compose exec -T api cat /data/database.password | tr -d '\n')
no_leaks "$(compose ps -a -q db-init)" "$app_password" ||
  fail "the database role's password shows in db-init's inspect or logs"
ok "the superuser's password stays out of the api; the role's is a private file only"
# backend/Dockerfile pins the worker's pg_dump to the db image's PostgreSQL release: a newer
# pg_dump can write SQL that the restore image's psql (the db image's own) can't run.
dump_version=$(compose run --rm -T --no-deps worker /usr/lib/postgresql/16/bin/pg_dump --version 2>&1 |
  sed -nE 's/^pg_dump \(PostgreSQL\) ([0-9]+\.[0-9]+).*/\1/p' || true)
server_version=$(psql_db -c 'SHOW server_version' | sed -nE 's/^([0-9]+\.[0-9]+).*/\1/p')
[ -n "$dump_version" ] && [ "$dump_version" = "$server_version" ] ||
  fail "the worker's pg_dump is ${dump_version:-missing}, the db server ${server_version:-unknown}"
ok "the worker's pg_dump is the db server's PostgreSQL release ($server_version)"
# Besides text and money, the two column kinds investments keeps: a logo's bytes (bytea, every
# byte value, an empty one) and units to 10 decimal places (numeric(28, 10), scale kept).
psql_db >/dev/null <<'SQL'
CREATE TABLE backup_probe (id int PRIMARY KEY, label text NOT NULL, amount numeric(18, 4) NOT NULL,
  logo bytea NOT NULL, units numeric(28, 10) NOT NULL);
INSERT INTO backup_probe VALUES
  (1, 'Invented grocer — café', -42.1000, '\x89504e470d0a1a0a005c27ff'::bytea, 0.0012345670),
  (2, 'Invented salary ç/ã', 1500.0000,
    (SELECT string_agg(set_byte('\x00'::bytea, 0, g), ''::bytea ORDER BY g) FROM generate_series(0, 255) g),
    123456789012345678.1234567890),
  (3, 'quote '' tab	end', 0.0001, ''::bytea, -0.0000000001);
SQL
# The worker's schedule off, so no automatic backup appears on its own mid-test (a run at
# 03:00 UTC); worker_run still queues one. Every backup below carries this row.
psql_db -c "INSERT INTO setting (key, value_plain, is_secret) VALUES ('backup.schedule', '\"off\"', false)" >/dev/null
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

# No --wait for the worker: its healthcheck is disabled, which Compose v2's --wait reports as
# an error ("has no healthcheck configured"). Up still waits for the api to be healthy, and
# worker_run waits for the job itself.
compose up -d worker >/dev/null
worker_backup
take_auto worker-generated
compose stop worker >/dev/null
no_partials "worker backup (generated key)"
sidecar_ok "$backups/worker-generated.sql.enc.hmac" || fail "worker sidecar format"
for f in worker-generated.sql.enc worker-generated.sql.enc.hmac; do
  [ -r "$backups/$f" ] || fail "$f is not readable by the host user"
  case $(mode_of "$backups/$f") in
    600 | 640) ;;
    *) fail "$f has mode $(mode_of "$backups/$f"), want 600 or 640" ;;
  esac
done
if [ "$(uname -s)" = Linux ]; then
  [ "$(group_of "$backups/worker-generated.sql.enc")" = "$(id -g)" ] || fail "worker backup is not in the folder's group"
  [ "$(mode_of "$backups/worker-generated.sql.enc")" = 640 ] || fail "worker backup is not group-readable"
fi
ok "worker backup: final names only, readable by the host user and by no one else"
# Section 2's --force-recreate replaces this container, so check its record now.
no_leaks "$(compose ps -a -q worker)" "$generated_key" "$(derive "$generated_key")" ||
  fail "the generated key or its backup password shows in the worker's inspect/logs"
ok "neither the generated key nor its backup password shows in the worker's inspect or logs"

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

# A file whose decryption fails only at the very end, under a matching HMAC (as from someone
# holding the key, or a file swapped after the check). Plain truncation tends to cut a line
# and psql stops on the syntax error, so build the worst case on purpose: every statement of
# a genuine backup up to its closing \unrestrict, then an open comment that swallows the rest,
# encrypted properly, plus one block that never decrypts. psql sees nothing wrong; only
# openssl fails, and none of it - not even --replace's DROP SCHEMA - may be committed.
gen_pass=$(derive "$generated_key")
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "pass:$gen_pass" \
  -in "$backups/legacy-generated.sql.enc" -out "$sandbox/plain.sql"
{
  sed '/^\\unrestrict /,$d' "$sandbox/plain.sql"
  printf -- '-- '
} >"$sandbox/cut.sql"
openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "pass:$gen_pass" \
  -in "$sandbox/cut.sql" -out "$sandbox/cut.enc"
while :; do
  cat "$sandbox/cut.enc" >"$backups/truncated.sql.enc"
  openssl rand 16 >>"$backups/truncated.sql.enc"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "pass:$gen_pass" \
    -in "$backups/truncated.sql.enc" -out /dev/null 2>/dev/null || break
done
openssl dgst -sha256 -hmac "$gen_pass" -r "$backups/truncated.sql.enc" |
  cut -d' ' -f1 >"$backups/truncated.sql.enc.hmac"
mutate # the extra row shows whether the old contents survived
refused "restore commits nothing when decryption fails at the end" "nothing was restored" \
  --replace truncated.sql.enc

# A backup taken before finpanel's own role, when the superuser owned every table (its
# OWNER TO lines name POSTGRES_USER), and one from a machine with another POSTGRES_USER: both
# load as finpanel's role, which then owns everything.
grep -q "OWNER TO $app_user;" "$sandbox/plain.sql" || fail "the backup names no owner"
for owner in "$pg_user" someone_else; do
  sed "s/OWNER TO $app_user;/OWNER TO $owner;/" "$sandbox/plain.sql" >"$sandbox/owner.sql"
  craft "$sandbox/owner.sql" "owner-$owner"
  compose run --rm -T restore --replace "owner-$owner.sql.enc" >/dev/null
  [ "$(fingerprint)" = "$expected" ] || fail "a backup owned by $owner -> new restore"
  [ "$(not_the_apps)" = 0 ] || fail "a backup owned by $owner left objects $app_user doesn't own"
  mutate
done
ok "backups whose tables belonged to the superuser or another user restore into $app_user"

# Crafted backups: a shell in the restore container, a program on the database server, another
# database. psql runs restricted and as finpanel's role, so each stops with nothing changed.
mark="/tmp/finpanel-pwned-$(openssl rand -hex 4)"
printf '\\! echo PWNED >&2\n' | cat - "$sandbox/plain.sql" >"$sandbox/shell.sql"
craft "$sandbox/shell.sql" crafted-shell
before=$(fingerprint)
out=$(compose run --rm -T restore --replace crafted-shell.sql.enc 2>&1) && fail "a \\! backup restored"
[ "$(fingerprint)" = "$before" ] || fail "a \\! backup changed the database"
printf '%s' "$out" | grep -q restricted || fail "a \\! backup: unexpected message: $out"
if printf '%s' "$out" | grep -q PWNED; then fail "a \\! backup ran a shell command"; fi
printf "COPY (SELECT 1) TO PROGRAM 'touch %s';\n" "$mark" | cat - "$sandbox/plain.sql" >"$sandbox/program.sql"
craft "$sandbox/program.sql" crafted-program
refused "restore refuses a backup that runs a program on the database server" \
  "nothing was restored" --replace crafted-program.sql.enc
compose exec -T db test ! -e "$mark" || fail "COPY ... TO PROGRAM ran on the database server"
printf '\\connect postgres\nCREATE TABLE stolen (x int);\n' | cat - "$sandbox/plain.sql" >"$sandbox/connect.sql"
craft "$sandbox/connect.sql" crafted-connect
refused "restore refuses a backup that connects to another database" \
  "nothing was restored" --replace crafted-connect.sql.enc
ok "crafted backups reach neither a shell, a program on the server nor another database"
psql_db -c "DELETE FROM backup_probe WHERE id = 99" >/dev/null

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

mutate
compose run --rm -T restore --replace worker-generated.sql.enc >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "worker backup -> new restore (generated key)"
ok "worker backup restores with the new restore (generated key)"

compose start api >/dev/null
empty_db
legacy restore "$backups/worker-generated.sql.enc" >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "worker backup -> legacy restore (generated key)"
ok "worker backup restores with the legacy restore.sh (generated key)"
compose stop api >/dev/null

# --- 2. FINPANEL_MASTER_KEY from the env file ----------------------------------------------
env_key=$(openssl rand -base64 32)
echo "FINPANEL_MASTER_KEY=$env_key" >>"$env_file"
legacy backup >/dev/null
take legacy-env
compose run --rm -T backup >/dev/null
take new-env
# Recreated so it reads the env file's new FINPANEL_MASTER_KEY (it starts the api too).
compose up -d --force-recreate worker >/dev/null
worker_backup
take_auto worker-env
compose stop api worker >/dev/null
no_partials "worker backup (env key)"

mutate
compose run --rm -T restore --replace backups/legacy-env.sql.enc >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "legacy backup -> new restore (env key)"
ok "legacy backup restores with the new restore (env key)"

empty_db
legacy restore "$backups/new-env.sql.enc" >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "new backup -> legacy restore (env key)"
ok "new backup restores with the legacy restore.sh (env key)"

mutate
compose run --rm -T restore --replace worker-env.sql.enc >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "worker backup -> new restore (env key)"
ok "worker backup restores with the new restore (env key)"
empty_db
legacy restore "$backups/worker-env.sql.enc" >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "worker backup -> legacy restore (env key)"
ok "worker backup restores with the legacy restore.sh (env key)"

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
docker run --rm --entrypoint sh -v "$project-owner:/b" "$backup_image" -c 'chown 4321:4321 /b'
compose run --rm -T -v "$project-owner:/backups" backup >/dev/null
owned=$(docker run --rm --entrypoint sh -v "$project-owner:/b" "$backup_image" \
  -c 'stat -c "%u:%g %a" /b/finpanel-*')
docker volume rm "$project-owner" >/dev/null
[ "$owned" = "$(printf '4321:4321 600\n4321:4321 600')" ] || fail "ownership on Linux: $owned"
ok "on a Linux filesystem, new backups go to the backups folder's owner, mode 600"

# Without group write the worker can't write there, and says how to fix it.
if [ "$(uname -s)" = Linux ]; then
  chmod g-w "$backups"
  compose up -d worker >/dev/null
  state=$(worker_run)
  compose stop api worker >/dev/null
  chmod g+w "$backups"
  [ "${state%%|*}" = failed ] || fail "an unwritable folder: the worker backup did not fail ($state)"
  printf '%s' "$state" | grep -q FINPANEL_BACKUP_GID || fail "an unwritable folder: unexpected message: $state"
  no_partials "unwritable folder"
  ok "an unwritable backups folder fails the worker's backup with the fix"
fi

# --- 4. the key leaks nowhere ---------------------------------------------------------------
compose run -T --name "$project-leakcheck" backup >/dev/null
take leakcheck
leaks=$(
  docker inspect "$project-leakcheck"
  docker logs "$project-leakcheck" 2>&1
  docker history --no-trunc "$backup_image"
  docker image inspect "$backup_image"
)
for secret in "$env_key" "$(derive "$env_key")" "$generated_key" "$(derive "$generated_key")"; do
  if printf '%s' "$leaks" | grep -qF -- "$secret"; then fail "a key shows in inspect/logs/history"; fi
done
ok "neither key nor backup password shows in docker inspect, logs or image history"

# The worker's own record: its env_file holds FINPANEL_MASTER_KEY when .env sets it, as the
# api's always has, so only the generated key and the derived passwords are checked here.
no_leaks "$(compose ps -a -q worker)" "$(derive "$env_key")" "$generated_key" "$(derive "$generated_key")" ||
  fail "a key shows in the worker's inspect/logs"
ok "neither the generated key nor a backup password shows in the worker's inspect or logs"

# --- 5. an install from before finpanel's own role ----------------------------------------------
# What its database looks like: the superuser owns it and everything in it, there is no role of
# finpanel's own, and the key-data volume holds no database password. Its next start switches.
compose stop api worker >/dev/null
psql_super -c "REASSIGN OWNED BY $app_user TO $pg_user" -c "DROP OWNED BY $app_user" >/dev/null
compose exec -T db psql -XAtq -v ON_ERROR_STOP=1 -U "$pg_user" -d postgres \
  -c "DROP ROLE $app_user" >/dev/null
compose run --rm -T --no-deps --entrypoint rm api /data/database.password
[ "$(not_the_apps)" != 0 ] || fail "the install from before still belongs to $app_user"
compose up -d --wait api >/dev/null
[ "$(fingerprint)" = "$expected" ] || fail "the switch to $app_user lost data"
[ "$(not_the_apps)" = 0 ] || fail "the switch left objects $app_user doesn't own"
api_roles=$(api_logs_in_as)
[ "$api_roles" = "$app_user:false" ] || fail "after the switch, the api logs in as: ${api_roles:-nobody}"
ok "an install from before switches to $app_user on its next start, with all its data"

echo "backup round-trip ok"
