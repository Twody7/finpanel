"""The databases a restore works with: the scratch one it loads into, and the swap.

CREATE, DROP and ALTER DATABASE run on an AUTOCOMMIT connection to the server's `postgres`
database: they can't run in a transaction, nor connected to the database they name. Every name
is finpanel's own (the live one from DATABASE_URL, `scratch_name`, `old_name`) and is quoted
as an identifier. Nothing a person sends reaches this SQL.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import re
import secrets
import signal
from collections.abc import AsyncIterator
from datetime import datetime

from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from finpanel.modules.backup.dump import dump_env

log = logging.getLogger("finpanel.backup")
_OTHER_USER = re.compile(r'role ".*" does not exist')
# psql's error lines. Its LINE, DETAIL and CONTEXT lines echo the dump's own rows: those stay
# out of the log.
_ERROR_LINE = re.compile(r"\b(?:ERROR|FATAL|PANIC|error):")
_RENAME_TRIES = 10


class LoadFailed(Exception):  # noqa: N818 - an outcome restore maps to its refusals
    """psql stopped on the backup's SQL. `other_user`: the dump names a role this server lacks."""

    def __init__(self, *, other_user: bool) -> None:
        super().__init__("the backup could not be loaded")
        self.other_user = other_user


def _ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def live_name(database_url: str) -> str:
    name = make_url(database_url).database
    if not name:
        raise ValueError("DATABASE_URL names no database")
    return name


def with_database(database_url: str, name: str) -> str:
    return make_url(database_url).set(database=name).render_as_string(hide_password=False)


def admin_engine(database_url: str) -> AsyncEngine:
    return create_async_engine(
        with_database(database_url, "postgres"), isolation_level="AUTOCOMMIT", poolclass=NullPool
    )


def _stem(live: str) -> str:
    # PostgreSQL names are at most 63 bytes; the suffixes below take at most 21.
    return live[:40]


def scratch_name(live: str) -> str:
    return f"{_stem(live)}_restore_{secrets.token_hex(6)}"


def old_name(live: str, now: datetime) -> str:
    return f"{_stem(live)}_old_{now:%Y%m%d%H%M%S}"


async def can_create_databases(admin: AsyncEngine) -> bool:
    async with admin.connect() as c:
        allowed = (
            await c.execute(
                text("select rolsuper or rolcreatedb from pg_roles where rolname = current_user")
            )
        ).scalar_one_or_none()
    return bool(allowed)


async def exists(admin: AsyncEngine, name: str) -> bool:
    async with admin.connect() as c:
        found = (
            await c.execute(text("select 1 from pg_database where datname = :n"), {"n": name})
        ).scalar_one_or_none()
    return found is not None


async def create(admin: AsyncEngine, name: str) -> None:
    async with admin.connect() as c:
        await c.execute(text(f"CREATE DATABASE {_ident(name)}"))


async def drop(admin: AsyncEngine, name: str) -> None:
    async with admin.connect() as c:
        await c.execute(text(f"DROP DATABASE IF EXISTS {_ident(name)} WITH (FORCE)"))


async def _terminate(c: AsyncConnection, name: str) -> None:
    await c.execute(
        text(
            "select pg_terminate_backend(pid) from pg_stat_activity "
            "where datname = :n and pid <> pg_backend_pid()"
        ),
        {"n": name},
    )


async def _rename(c: AsyncConnection, old: str, new: str) -> None:
    """A backend just told to end can take a moment to go: try again briefly."""
    for attempt in range(_RENAME_TRIES):
        try:
            await c.execute(text(f"ALTER DATABASE {_ident(old)} RENAME TO {_ident(new)}"))
            return
        except DBAPIError as exc:
            if "being accessed by other users" not in str(exc) or attempt == _RENAME_TRIES - 1:
                raise
            await _terminate(c, old)
            await asyncio.sleep(0.5)


async def swap(admin: AsyncEngine, live: str, scratch: str, old: str) -> None:
    """Puts `scratch` in place of `live`, which is kept as `old` until the api's next start.
    New connections to `live` are refused first, then the rest are ended. A failed second
    rename undoes the first, so `live` is never left missing."""
    async with admin.connect() as c:
        await c.execute(text(f"ALTER DATABASE {_ident(live)} ALLOW_CONNECTIONS false"))
        try:
            await _terminate(c, live)
            await _rename(c, live, old)
        except BaseException:
            await c.execute(text(f"ALTER DATABASE {_ident(live)} ALLOW_CONNECTIONS true"))
            raise
        try:
            await _rename(c, scratch, live)
        except BaseException:
            await _rename(c, old, live)
            await c.execute(text(f"ALTER DATABASE {_ident(live)} ALLOW_CONNECTIONS true"))
            raise


async def swap_back(admin: AsyncEngine, live: str, old: str, restored: str) -> None:
    """Undoes a `swap` whose restore can't finish: `old` is `live` again and takes connections
    (the swap closed it to them), and the restored database goes back to `restored`."""
    await swap(admin, live, old, restored)
    async with admin.connect() as c:
        await c.execute(text(f"ALTER DATABASE {_ident(live)} ALLOW_CONNECTIONS true"))


async def leftovers(admin: AsyncEngine, live: str) -> list[str]:
    """What earlier restores left: `<live>_old_<stamp>` and `<live>_restore_<hex>`."""
    pattern = re.compile(
        rf"\A{re.escape(_stem(live))}_(?:old_[0-9]{{14}}|restore_[0-9a-f]{{12}})\Z"
    )
    async with admin.connect() as c:
        names = (await c.execute(text("select datname from pg_database"))).scalars().all()
    return sorted(n for n in names if pattern.fullmatch(n))


async def read_revision(url: str) -> str | None:
    """The Alembic revision of the database at `url`, or None when it holds no finpanel."""
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with engine.connect() as c:
            if (
                await c.execute(text("select to_regclass('public.alembic_version')"))
            ).scalar() is None:
                return None
            rows = (
                (await c.execute(text("select version_num from alembic_version"))).scalars().all()
            )
    finally:
        await engine.dispose()
    return str(rows[0]) if len(rows) == 1 else None


async def load(binary: str, url: str, chunks: AsyncIterator[bytes]) -> None:
    """Feeds the decrypted SQL to psql against `url`, stopping at the first error. Plaintext
    goes through psql's stdin only, never to disk. Raises LoadFailed; an error from `chunks`
    itself (a bad final block) kills psql and propagates as it is."""
    try:
        proc = await asyncio.create_subprocess_exec(
            binary,
            "-X",
            "-q",
            "-v",
            "ON_ERROR_STOP=1",
            "-f",
            "-",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.PIPE,
            env=dump_env(url),
            start_new_session=True,
        )
    except FileNotFoundError as exc:
        raise LoadFailed(other_user=False) from exc
    assert proc.stdin is not None and proc.stderr is not None
    errors = asyncio.ensure_future(proc.stderr.read())
    try:
        try:
            async for chunk in chunks:
                proc.stdin.write(chunk)
                await proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass  # psql stopped on an error: its exit code and stderr say which
        proc.stdin.close()
        code = await proc.wait()
        stderr = (await errors).decode(errors="replace")
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            await proc.wait()
        if not errors.done():
            errors.cancel()
    if code != 0:
        # The api's own log, through the redaction filter; never shown on the page.
        detail = " | ".join(line for line in stderr.splitlines() if _ERROR_LINE.search(line))
        log.warning("restore could not load the backup", extra={"detail": detail[-300:]})
        raise LoadFailed(other_user=bool(_OTHER_USER.search(stderr)))
