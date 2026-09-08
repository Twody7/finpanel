#!/usr/bin/env bash
# Dump the database and encrypt it with openssl using a key derived from the master key.
set -euo pipefail
cd "$(dirname "$0")/.."
source .env

out="backups/finpanel-$(date +%Y%m%d-%H%M%S).sql.enc"
mkdir -p backups
export FINPANEL_BACKUP_PASS
FINPANEL_BACKUP_PASS=$(printf '%s' "$FINPANEL_MASTER_KEY" | sha256sum | cut -c1-64)

docker compose exec -T db pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB" \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:FINPANEL_BACKUP_PASS -out "$out"

echo "wrote $out (FINPANEL_MASTER_KEY is required to restore this backup; see scripts/restore.sh)"
