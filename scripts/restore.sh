#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[ $# -eq 1 ] || { echo "usage: scripts/restore.sh backups/<file>.sql.enc"; exit 1; }
source .env

export FINPANEL_BACKUP_PASS
FINPANEL_BACKUP_PASS=$(printf '%s' "$FINPANEL_MASTER_KEY" | sha256sum | cut -c1-64)

echo "note: FINPANEL_MASTER_KEY must match the value used at backup time to decrypt this file"

openssl enc -d -aes-256-cbc -pbkdf2 -salt -pass env:FINPANEL_BACKUP_PASS -in "$1" \
  | docker compose exec -T db psql -U "$POSTGRES_USER" "$POSTGRES_DB"
