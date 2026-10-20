"""Why an automatic backup didn't happen, worded for the Backups tab and the bell.

A run's error is stored as text and passes through `redact_text`, so none of these may hold
a secret, nor a "<secret word>=" pair the redaction would eat.
"""

from __future__ import annotations


class BackupError(Exception):
    """A backup run that failed for a reason the household can act on."""


NOT_MOUNTED = (
    "The backups folder isn't mounted into the worker. Update docker-compose.yml to this "
    "release's and run docker compose up -d."
)
NOT_WRITABLE = (
    "The worker can't write to the backups folder. On Linux, a folder Docker created belongs "
    'to root: first make it yours (sudo chown "$(id -u):$(id -g)" backups). Then add '
    "FINPANEL_BACKUP_GID with your group id (from id -g) to .env, let your group into the "
    "folder (chmod g+rwx backups) and run docker compose up -d."
)
PG_DUMP_MISSING = "pg_dump isn't in the worker's image. Rebuild it: docker compose up -d --build."
KEY_NOT_CANONICAL = (
    "FINPANEL_MASTER_KEY in .env isn't written as 44 base64 characters on one line, the way "
    "openssl rand -base64 32 writes it, so docker compose run --rm restore would derive a "
    "different password from it. Remove the spaces or line breaks around it, then run "
    "docker compose up -d."
)
KEY_ONLY_IN_FILE = (
    "The master key is set only through FINPANEL_MASTER_KEY_FILE, which docker compose run "
    "--rm restore doesn't read, so it couldn't open these backups. Also set the same key as "
    "FINPANEL_MASTER_KEY in .env, then run docker compose up -d."
)
KEY_UNREADABLE = (
    "The worker can't read the master key finpanel generated on the key-data volume. Check "
    "that /data/master.key holds the key you saved during setup, then run docker compose up -d."
)
PG_DUMP_NOT_ABSOLUTE = (
    "FINPANEL_PG_DUMP must be an absolute path to pg_dump, such as "
    "/usr/lib/postgresql/16/bin/pg_dump. Fix it in .env, then run docker compose up -d."
)
