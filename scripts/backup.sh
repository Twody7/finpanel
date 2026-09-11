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
  | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:FINPANEL_BACKUP_PASS -out "$out"

# AES-CBC gives confidentiality only. The HMAC sidecar lets restore.sh refuse a file that was
# tampered with (or corrupted) instead of piping altered SQL into psql.
openssl dgst -sha256 -hmac "$FINPANEL_BACKUP_PASS" -r "$out" | cut -d' ' -f1 > "$out.hmac"

echo "wrote $out and $out.hmac (keep both; the encryption key is required to restore, see scripts/restore.sh)"
