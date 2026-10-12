#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -eq 1 ] || { echo "usage: scripts/restore.sh backups/<file>.sql.enc"; exit 1; }
source .env

# The encryption key: the operator's own from .env, or the one finpanel generated on first
# start (kept on the key-data volume, readable from the running api container).
master_key="${FINPANEL_MASTER_KEY:-}"
if [ -z "$master_key" ]; then
  master_key=$(docker compose exec -T api cat /data/master.key | tr -d '\n')
fi
[ -n "$master_key" ] || { echo "no encryption key found in .env or the api container" >&2; exit 1; }
export FINPANEL_BACKUP_PASS
FINPANEL_BACKUP_PASS=$(printf '%s' "$master_key" | sha256sum | cut -c1-64)

echo "note: the encryption key must match the one in use at backup time to decrypt this file"

# Verify the HMAC before a single byte reaches psql.
[ -f "$1.hmac" ] || { echo "missing $1.hmac: refusing to restore an unauthenticated backup" >&2; exit 1; }
expected=$(tr -d '[:space:]' < "$1.hmac")
actual=$(openssl dgst -sha256 -hmac "$FINPANEL_BACKUP_PASS" -r "$1" | cut -d' ' -f1)
[ "$expected" = "$actual" ] || { echo "HMAC mismatch: the backup was modified or the key is wrong" >&2; exit 1; }

openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:FINPANEL_BACKUP_PASS -in "$1" \
  | docker compose exec -T db psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$POSTGRES_DB"
