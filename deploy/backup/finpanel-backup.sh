#!/bin/bash
# finpanel backup and restore, run in a one-shot container (see docs/guides/backups.md):
#   docker compose run --rm backup
#   docker compose run --rm restore [--replace] backups/<file>.sql.enc
#
# The file format is fixed, so a backup made by any finpanel version restores with any other:
#   password             first 64 characters of the sha256 hex digest of the master key
#   <name>.sql.enc       plain pg_dump through openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt
#   <name>.sql.enc.hmac  hex HMAC-SHA256 of <name>.sql.enc keyed with the password, and a newline
# scripts/tests/backup-roundtrip.sh holds it to the host scripts finpanel used before.
set -euo pipefail
umask 077

backups=/backups
# A compose `configs:` file, not environment variables, so `docker inspect` never shows them.
secrets=/run/finpanel/backup.env
# The key finpanel generates on first start: the key-data volume, mounted read-only.
generated_key=/data/master.key
# The password of finpanel's own database role (PGUSER), which db-init writes on the same
# volume. This tool never logs in as the database's superuser.
database_password=/data/database.password

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

# Exports PGPASSWORD and FINPANEL_BACKUP_PASS. Builtins and pipes only: neither the key nor the
# password ever sits in a command line, where `ps` on a Linux host would show it.
load_secrets() {
  local line key=""
  [ -r "$secrets" ] || die "$secrets is missing: run this through docker compose (see docs/guides/backups.md)"
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      FINPANEL_MASTER_KEY=*) key=${line#FINPANEL_MASTER_KEY=} ;;
    esac
  done <"$secrets"
  [ -r "$database_password" ] || die "$database_password is missing: db-init writes it" \
    "(docker compose run starts it first; see docs/guides/backups.md)"
  IFS= read -r PGPASSWORD <"$database_password" || [ -n "$PGPASSWORD" ] ||
    die "$database_password is empty"
  export PGPASSWORD
  # The operator's own key from .env first, else the one finpanel generated.
  if [ -z "$key" ] && [ -f "$generated_key" ]; then
    key=$(tr -d '\n' <"$generated_key")
  fi
  [ -n "$key" ] || die "no encryption key: FINPANEL_MASTER_KEY is not set in .env and the" \
    "key-data volume holds no generated key (start finpanel once, or set FINPANEL_MASTER_KEY)"
  FINPANEL_BACKUP_PASS=$(printf '%s' "$key" | sha256sum | cut -c1-64)
  export FINPANEL_BACKUP_PASS
}

# The password XOR a pad byte, as hex.
pad_hex() {
  local i code out=""
  for ((i = 0; i < 64; i++)); do
    printf -v code '%d' "'${FINPANEL_BACKUP_PASS:i:1}"
    printf -v out '%s%02x' "$out" $((code ^ $1))
  done
  printf '%s' "$out"
}

# HMAC-SHA256 (RFC 2104) of a file: the digest `openssl dgst -sha256 -hmac <password> -r`
# prints, without putting the password in openssl's arguments. The 64-character password is
# exactly SHA-256's block size, so it is the HMAC key as is (no hashing, no zero padding).
hmac_hex() {
  local inner
  [ ${#FINPANEL_BACKUP_PASS} -eq 64 ] || die "unexpected backup password length"
  inner=$({
    pad_hex 0x36 | xxd -r -p
    cat -- "$1"
  } | sha256sum | cut -c1-64)
  {
    pad_hex 0x5c
    printf '%s' "$inner"
  } | xxd -r -p | sha256sum | cut -c1-64
}

backup() {
  local name tmp mac owner
  [ $# -eq 0 ] || die "usage: docker compose run --rm backup"
  [ -d "$backups" ] && [ -w "$backups" ] || die "the backups folder is not mounted writable"
  load_secrets

  name="finpanel-$(date -u +%Y%m%d-%H%M%S).sql.enc"
  [ ! -e "$backups/$name" ] || die "backups/$name already exists"
  # Written under a hidden name and renamed at the end, so a failed run leaves no file that
  # looks like a backup.
  tmp="$backups/.$name.partial"
  trap 'rm -f -- "$tmp" "$tmp.hmac"' EXIT

  pg_dump | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
    -pass env:FINPANEL_BACKUP_PASS -out "$tmp"
  # AES-CBC gives confidentiality only. The HMAC sidecar lets restore refuse a file that was
  # tampered with (or corrupted) instead of piping altered SQL into psql.
  mac=$(hmac_hex "$tmp")
  printf '%s\n' "$mac" >"$tmp.hmac"

  # Both files are private (umask 077). Hand them to whoever owns the backups folder: the host
  # user on a Linux bind mount, where this container's root would otherwise keep them.
  owner=$(stat -c '%u:%g' "$backups")
  chown "$owner" "$tmp" "$tmp.hmac" ||
    printf 'warning: could not hand the backup to the owner of the backups folder (%s)\n' \
      "$owner" >&2
  mv -- "$tmp" "$backups/$name"
  mv -- "$tmp.hmac" "$backups/$name.hmac"
  trap - EXIT
  echo "wrote backups/$name and backups/$name.hmac (keep both; restoring needs the same encryption key)"
}

# The decrypted dump on stdin, as psql may run it (the in-app restore's DumpFilter, in awk):
# outside COPY data, pg_dump's own `\restrict` / `\unrestrict` lines go (psql runs under a key
# of this run's, which refuses a second one) and so do its `ALTER … OWNER TO …` lines (the
# objects belong to the role that loads them, finpanel's own, whatever user the backup was
# made with). COPY data passes untouched: there a line starting `\r` is a carriage return.
filter_dump() {
  awk '
    copy { print; if ($0 == "\\." || $0 == "\\.\r") copy = 0; next }
    /^\\(restrict|unrestrict) / { next }
    /^ALTER [A-Z ]+ .+ OWNER TO [^;]+;\r?$/ { next }
    /^COPY .+ FROM stdin;\r?$/ { copy = 1 }
    { print }
  '
}

restore() {
  # work is global: the EXIT trap that removes it runs after this function has returned.
  local replace=0 name file expected actual others objects lock
  if [ "${1:-}" = "--replace" ]; then
    replace=1
    shift
  fi
  [ $# -eq 1 ] || die "usage: docker compose run --rm restore [--replace] backups/<file>.sql.enc"
  # backups/<file>, ./backups/<file>, backups\<file> (Windows) or just <file>: restore reads
  # only from the backups folder.
  name=${1//\\//}
  name=${name##*/}
  file="$backups/$name"
  [ -f "$file" ] || die "backups/$name not found (restore reads from the backups folder)"
  [ -f "$file.hmac" ] ||
    die "missing backups/$name.hmac: refusing to restore an unauthenticated backup"
  load_secrets
  echo "note: the encryption key must match the one in use at backup time to decrypt this file"

  # Work from a private copy, so the HMAC check and the decryption read the same bytes whatever
  # happens to the file in the backups folder in between. It goes on the container's disk
  # (/var/tmp), not the RAM-backed /tmp, and is ciphertext like the original.
  work=$(mktemp -d /var/tmp/finpanel-restore.XXXXXX)
  trap 'rm -rf -- "$work"' EXIT
  cp -- "$file" "$work/backup.enc"

  # Verify the HMAC before a single byte reaches psql.
  expected=$(tr -d '[:space:]' <"$file.hmac" | tr 'A-F' 'a-f')
  actual=$(hmac_hex "$work/backup.enc")
  [ "$expected" = "$actual" ] || die "HMAC mismatch: the backup was modified or the key is wrong"

  others=$(psql -XAtq -c "SELECT count(*) FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
    AND backend_type = 'client backend'")
  [ "$others" = 0 ] || die "$others other connection(s) to the database:" \
    "stop the api and worker first (docker compose stop api worker)"
  objects=$(psql -XAtq -c "SELECT count(*) FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'")
  if [ "$objects" != 0 ] && [ "$replace" = 0 ]; then
    die "the database is not empty. Run restore with --replace to swap its contents for the" \
      "backup's (in one transaction: on any error nothing changes)"
  fi

  # A backup is only as trustworthy as whoever chose its key, so its SQL runs with the same two
  # locks as a restore from the browser: as finpanel's own role, which is no superuser (no
  # `COPY … TO PROGRAM`, no other database), and in a restricted psql, where any backslash
  # command in the stream (`\!`, a shell in this container) stops the load. The key is this
  # run's own, so the dump can't know it.
  lock=$(openssl rand -hex 32)
  # One transaction, opened and committed here: the old contents go only if the whole backup
  # goes in. (psql --single-transaction would commit at the end of its input even when the
  # decryption feeding it had failed.) If openssl fails, no COMMIT is sent and the transaction,
  # --replace's DROP SCHEMA included, rolls back when psql disconnects.
  if ! {
    printf '\\restrict %s\nBEGIN;\n' "$lock"
    if [ "$replace" = 1 ]; then
      printf '%s\n' "SET client_min_messages = warning;" "DROP SCHEMA public CASCADE;" \
        "CREATE SCHEMA public AUTHORIZATION pg_database_owner;" \
        "GRANT USAGE ON SCHEMA public TO PUBLIC;"
    fi
    # pipefail: a failed decryption fails this pipeline, and no COMMIT follows.
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt \
      -pass env:FINPANEL_BACKUP_PASS -in "$work/backup.enc" | filter_dump || exit 1
    printf '\nCOMMIT;\n'
  } | psql -X -q -v ON_ERROR_STOP=1 -f - >/dev/null 2>"$work/psql.err"; then
    cat -- "$work/psql.err" >&2
    # The dump grants something to a database user this server lacks.
    if grep -q 'role ".*" does not exist' "$work/psql.err"; then
      die "nothing was restored: the backup names a database user this server lacks. Set" \
        "POSTGRES_USER in .env to the one in use where the backup was made"
    fi
    die "nothing was restored: the backup could not be decrypted or applied"
  fi
  cat -- "$work/psql.err" >&2
  echo "restored backups/$name; start finpanel again with: docker compose up -d"
}

case "${1:-}" in
  backup) shift && backup "$@" ;;
  restore) shift && restore "$@" ;;
  *) die "usage: finpanel-backup backup | finpanel-backup restore [--replace] <file>" ;;
esac
