#!/usr/bin/env bash
# Kept so existing habits keep working: scripts/restore.sh [--replace] backups/<file>.sql.enc.
# The restore itself runs in a container and needs nothing on the host but Docker: see README,
# "Backups and the master key".
set -euo pipefail
cd "$(dirname "$0")/.."
exec docker compose run --rm --build restore "$@"
