#!/usr/bin/env bash
# Kept so existing habits and cron jobs keep working. The backup itself runs in a container
# and needs nothing on the host but Docker: see README, "Backups and the master key".
set -euo pipefail
cd "$(dirname "$0")/.."
exec docker compose run --rm --build backup "$@"
