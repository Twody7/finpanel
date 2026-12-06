#!/bin/sh
set -eu
case "${1:-api}" in
  api)
    # A restore cut between its two renames leaves no live database, and a failed undo can
    # leave it refusing connections: either fails the migrations. Put it right first
    # (modules/backup/startup.py; best effort, it never fails the start itself).
    python -m finpanel.modules.backup.startup
    python -c "from finpanel.core.config import get_settings; from finpanel.core.migrations import run_migrations; run_migrations(get_settings().database_url.get_secret_value())"
    exec uvicorn finpanel.main:create_app --factory --host 0.0.0.0 --port 8000 --no-proxy-headers ;;
  worker)
    exec python -m finpanel.worker ;;
  db-init)
    # The compose service db-init, before the api: finpanel's own database role
    # (modules/backup/dbrole.py), made or checked with the superuser's login.
    exec python -m finpanel.modules.backup.dbrole ;;
  reset-account)
    shift; exec python -m finpanel.cli reset-account "$@" ;;
  migrate)
    exec python -c "from finpanel.core.config import get_settings; from finpanel.core.migrations import run_migrations; run_migrations(get_settings().database_url.get_secret_value())" ;;
  *) exec "$@" ;;
esac
