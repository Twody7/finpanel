#!/usr/bin/env bash
# Dump the database and encrypt it with openssl using a key derived from the master key.
set -euo pipefail
cd "$(dirname "$0")/.."
source .env

out="backups/finpanel-$(date +%Y%m%d-%H%M%S).sql.enc"
mkdir -p backups
# The encryption key: the operator's own from .env, or the one finpanel generated on first
# start (kept on the key-data volume, readable from the running api container).
master_key="${FINPANEL_MASTER_KEY:-}"
if [ -z "$master_key" ]; then
  master_key=$(docker compose exec -T api cat /data/master.key | tr -d '\n')
fi
[ -n "$master_key" ] || { echo "no encryption key found in .env or the api container" >&2; exit 1; }
export FINPANEL_BACKUP_PASS
FINPANEL_BACKUP_PASS=$(printf '%s' "$master_key" | sha256sum | cut -c1-64)

docker compose exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:FINPANEL_BACKUP_PASS -out "$out"

echo "wrote $out (the encryption key is required to restore this backup; see scripts/restore.sh)"
