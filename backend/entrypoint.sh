#!/bin/sh
set -eu
case "${1:-api}" in
  api)
    python -c "from finpanel.core.config import get_settings; from finpanel.core.migrations import run_migrations; run_migrations(get_settings().database_url.get_secret_value())"
    exec uvicorn finpanel.main:create_app --factory --host 0.0.0.0 --port 8000 --proxy-headers --forwarded-allow-ips='*' ;;
  worker)
    exec python -m finpanel.worker ;;
  reset-account)
    shift; exec python -m finpanel.cli reset-account "$@" ;;
  migrate)
    exec python -c "from finpanel.core.config import get_settings; from finpanel.core.migrations import run_migrations; run_migrations(get_settings().database_url.get_secret_value())" ;;
  *) exec "$@" ;;
esac
