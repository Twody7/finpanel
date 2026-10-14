"""pg_dump as a stream of chunks: no shell, no temporary file, none of finpanel's environment."""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
from collections.abc import AsyncGenerator

from sqlalchemy.engine import make_url

from finpanel.modules.backup.errors import PG_DUMP_MISSING, BackupError

CHUNK = 64 * 1024
# A backup taken by this job would otherwise carry its own run as "running"; the restored
# instance's worker then fails it as interrupted and the bell reports a failed backup right
# after a good restore. The table itself (and its schema) stays in the dump.
EXCLUDE_JOB_HISTORY = "--exclude-table-data=public.job_run"
# A table lock it can't get in 5 minutes (a migration, a stuck transaction) fails the run with
# pg_dump's own message, rather than leaving it "running", and the queue behind it, for ever.
LOCK_WAIT_TIMEOUT = "--lock-wait-timeout=5min"


def dump_env(database_url: str) -> dict[str, str]:
    """libpq's variables for the connection, and nothing else.

    The child never inherits FINPANEL_MASTER_KEY. The database password goes in PGPASSWORD,
    readable only by this same user (like the DATABASE_URL the worker already holds), never
    in pg_dump's arguments, which `ps` shows to every user of the host.
    """
    url = make_url(database_url)
    env = {
        "PATH": "/usr/local/bin:/usr/bin:/bin",
        "PGHOST": url.host or "localhost",
        "PGPORT": str(url.port or 5432),
        "PGUSER": url.username or "",
        "PGDATABASE": url.database or "",
        "PGCONNECT_TIMEOUT": "10",
    }
    if url.password:
        env["PGPASSWORD"] = str(url.password)
    return env


async def pg_dump(database_url: str, binary: str) -> AsyncGenerator[bytes, None]:
    """Yields the plain SQL dump in chunks; raises BackupError if pg_dump fails.

    Close it with `contextlib.aclosing`: a consumer that stops early (a full disk) then kills
    pg_dump instead of leaving it blocked on a full pipe. pg_dump runs in its own session so
    the kill takes its whole process group: asyncio's `wait()` also waits for the pipes to
    close, which anything still holding them would otherwise prevent for ever.
    """
    try:
        proc = await asyncio.create_subprocess_exec(
            binary,
            "--no-password",
            LOCK_WAIT_TIMEOUT,
            EXCLUDE_JOB_HISTORY,
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=dump_env(database_url),
            start_new_session=True,
        )
    except FileNotFoundError as exc:
        raise BackupError(PG_DUMP_MISSING) from exc
    assert proc.stdout is not None and proc.stderr is not None
    errors = asyncio.ensure_future(proc.stderr.read())
    try:
        while chunk := await proc.stdout.read(CHUNK):
            yield chunk
        code = await proc.wait()
        stderr = await errors
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            # A consumer that awaited between chunks lets the reader fill and pause stdout,
            # and then the pipe's end is never read: `wait()` would wait for it for ever.
            # Everything that writes to it is dead now, so this read ends.
            while await proc.stdout.read(CHUNK):
                pass
            await proc.wait()
        if not errors.done():
            errors.cancel()
    if code != 0:
        detail = stderr.decode(errors="replace").strip()[-500:]
        raise BackupError(f"pg_dump stopped with exit code {code}: {detail}")
