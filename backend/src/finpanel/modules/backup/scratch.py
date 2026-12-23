"""The databases a restore works with: the scratch one it loads into, and the swap.

CREATE, DROP and ALTER DATABASE run on an AUTOCOMMIT connection to the server's `postgres`
database: they can't run in a transaction, nor connected to the database they name. Every name
is finpanel's own (the live one from DATABASE_URL, `scratch_name`, `old_name`, `loader_name`)
and is quoted as an identifier. Nothing a person sends reaches this SQL.

A backup is only as trustworthy as whoever chose its key, so its SQL is loaded behind two
locks (`add_loader`, `load`):
- psql runs restricted (`\\restrict`): every backslash command in the stream (`\\!`, a shell in
  this container; `\\connect`, another database) stops the load;
- it logs in as a throwaway role that owns the scratch database and nothing else, so the
  server refuses what only a superuser may do (`COPY … TO PROGRAM`, `DROP DATABASE` of the live
  one, an untrusted extension such as dblink).
What such a role can still create (a trigger, a rule, a default) would run as finpanel's own
role after the swap: `catalog` lets the restore refuse anything the live database lacks.

finpanel's own role is no superuser (`dbrole`): it may create databases and roles, owns the live
database, and holds the loader role it creates (`createrole_self_grant`), which is what lets it
hand the scratch database to the loader, take back what the loader made, and drop it. It ends
only the sessions it may (`_terminate`): a superuser's session to the live database makes the
rename wait, then fail with nothing changed.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hashlib
import hmac
import logging
import os
import re
import secrets
import signal
from collections.abc import AsyncGenerator, AsyncIterator, Iterable
from datetime import datetime
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from finpanel.modules.backup.dump import dump_env

log = logging.getLogger("finpanel.backup")
_OTHER_USER = re.compile(r'role ".*" does not exist')
# psql's error lines. Its LINE, DETAIL and CONTEXT lines echo the dump's own rows: those stay
# out of the log, and quoted values in the error lines themselves are masked.
_ERROR_LINE = re.compile(r"\b(?:ERROR|FATAL|PANIC|error):")
_QUOTED = re.compile(r"\"[^\"]*(?:\"|$)|'[^']*(?:'|$)")
_RENAME_TRIES = 10
# PostgreSQL's insufficient_privilege, and what `sessions` calls a session with no role.
INSUFFICIENT_PRIVILEGE = "42501"
SERVER_PROCESS = "server process"
# The longest line a backup may hold. pg_dump writes one row of COPY data, or one statement's
# line, per line: finpanel's longest are far below this. A longer one is refused rather than
# held whole in the api's memory.
MAX_LINE_BYTES = 64 * 1024 * 1024


class LineTooLong(Exception):  # noqa: N818 - an outcome `load` maps to LoadFailed
    """A line of the backup is longer than MAX_LINE_BYTES."""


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


def with_role(database_url: str, role: str, password: str | None) -> str:
    """`database_url` logged in as `role` (with `password`, or none)."""
    url = make_url(database_url).set(username=role, password=password)
    return url.render_as_string(hide_password=False)


def _engine(database_url: str, **kw: Any) -> AsyncEngine:
    return create_async_engine(database_url, poolclass=NullPool, **kw)


def admin_engine(database_url: str) -> AsyncEngine:
    return _engine(with_database(database_url, "postgres"), isolation_level="AUTOCOMMIT")


def _pinned(database_url: str) -> AsyncEngine:
    """finpanel's own role in a database the backup filled: `pg_catalog` alone on the search
    path, so no function, operator or setting the backup made stands in for a built-in."""
    return _engine(database_url, connect_args={"server_settings": {"search_path": "pg_catalog"}})


def _stem(live: str) -> str:
    # PostgreSQL names are at most 63 bytes; the suffixes below take at most 21.
    return live[:40]


def scratch_name(live: str) -> str:
    return f"{_stem(live)}_restore_{secrets.token_hex(6)}"


def old_name(live: str, now: datetime) -> str:
    return f"{_stem(live)}_old_{now:%Y%m%d%H%M%S}"


def loader_name(live: str) -> str:
    return f"{_stem(live)}_loader_{secrets.token_hex(6)}"


async def can_create_databases(admin: AsyncEngine) -> bool:
    """finpanel's role may make the scratch database and the loader role a restore needs."""
    async with admin.connect() as c:
        allowed = (
            await c.execute(
                text(
                    "select rolsuper or (rolcreatedb and rolcreaterole) from pg_roles "
                    "where rolname = current_user"
                )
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
    """FORCE ends the sessions finpanel's role may end. PostgreSQL 16 refuses it to a role
    that isn't superuser while one of the server's own processes is on the database, an
    autovacuum worker that came to tidy a restore's leftover (FORCE's check reads its missing
    role as one finpanel's may not signal), though a plain DROP ends autovacuum itself and
    waits for it. So when only the server's own processes are left, the plain DROP goes
    ahead; a session of a role finpanel's may not end (a superuser's) still stops it."""
    statement = f"DROP DATABASE IF EXISTS {_ident(name)}"
    try:
        async with admin.connect() as c:
            await c.execute(text(f"{statement} WITH (FORCE)"))
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != INSUFFICIENT_PRIVILEGE:
            raise
        if any(held != SERVER_PROCESS for held in await sessions(admin, name)):
            raise
        async with admin.connect() as c:
            await c.execute(text(statement))


async def sessions(admin: AsyncEngine, name: str) -> list[str]:
    """The role of each session on database `name` (no queries, no addresses), what a drop
    that failed can log about what held it. A session with no role is the server's own (an
    autovacuum worker, say); the server shows finpanel's role no more than that of another's."""
    async with admin.connect() as c:
        rows = await c.execute(
            text(
                "select coalesce(usename, :server) from pg_stat_activity "
                "where datname = :n and pid <> pg_backend_pid() order by 1"
            ),
            {"n": name, "server": SERVER_PROCESS},
        )
        return list(rows.scalars())


def scram_verifier(password: str, *, salt: bytes | None = None, iterations: int = 4096) -> str:
    """The SCRAM-SHA-256 verifier PostgreSQL stores for `password` (RFC 5802/7677), so CREATE
    and ALTER ROLE never carry the password itself into the server's statement log."""
    salt = os.urandom(16) if salt is None else salt
    salted = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, iterations)
    stored = hashlib.sha256(hmac.new(salted, b"Client Key", hashlib.sha256).digest()).digest()
    server = hmac.new(salted, b"Server Key", hashlib.sha256).digest()

    def b64(raw: bytes) -> str:
        return base64.b64encode(raw).decode()

    return f"SCRAM-SHA-256${iterations}:{b64(salt)}${b64(stored)}:{b64(server)}"


async def add_loader(admin: AsyncEngine, database_url: str, database: str, role: str) -> str:
    """Creates `role`: it can log in, owns `database`, and holds no other right. Returns the
    URL that logs in as it; its random password is in that URL only, never on an argv or in a
    log. Nobody else may connect to `database` meanwhile (superusers aside)."""
    password = secrets.token_hex(32)
    async with admin.connect() as c:
        # A role that isn't a superuser holds what it creates with ADMIN only: SET lets it give
        # the loader the database, INHERIT lets it take back (REASSIGN OWNED) what the loader
        # made. A superuser needs neither, and gets neither.
        await c.execute(text("SET createrole_self_grant = 'set, inherit'"))
        # As the driver's own SQL: text() would read the verifier's colons as parameters.
        await c.exec_driver_sql(
            f"CREATE ROLE {_ident(role)} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
            f"NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD '{scram_verifier(password)}'"
        )
        await c.execute(text(f"ALTER DATABASE {_ident(database)} OWNER TO {_ident(role)}"))
        await c.execute(text(f"REVOKE ALL ON DATABASE {_ident(database)} FROM PUBLIC"))
    url = make_url(database_url).set(database=database, username=role, password=password)
    return url.render_as_string(hide_password=False)


async def remove_loader(admin: AsyncEngine, database_url: str, database: str, role: str) -> None:
    """Hands everything `role` made in `database` (and the database) to finpanel's own role,
    resets what the backup set on the database, and drops `role`. Raises if any step fails."""
    async with admin.connect() as c:
        await c.execute(
            text(
                "select pg_terminate_backend(pid) from pg_stat_activity "
                "where usename = :r and pid <> pg_backend_pid()"
            ),
            {"r": role},
        )
        await c.execute(text(f"ALTER DATABASE {_ident(database)} RESET ALL"))
        await c.execute(text(f"ALTER DATABASE {_ident(database)} OWNER TO CURRENT_USER"))
        await c.execute(text(f"GRANT CONNECT, TEMPORARY ON DATABASE {_ident(database)} TO PUBLIC"))
    inside = _pinned(with_database(database_url, database))
    try:
        async with inside.begin() as c:
            await c.execute(text(f"REASSIGN OWNED BY {_ident(role)} TO CURRENT_USER"))
            await c.execute(text(f"DROP OWNED BY {_ident(role)}"))
    finally:
        await inside.dispose()
    await drop_role(admin, role)


async def drop_role(admin: AsyncEngine, role: str) -> None:
    async with admin.connect() as c:
        await c.execute(text(f"DROP ROLE IF EXISTS {_ident(role)}"))


async def _terminate(c: AsyncConnection, name: str) -> None:
    """Ends the client sessions to `name` that finpanel's role may end: all of them for a
    superuser, else those of roles whose privileges it has (its own, its loaders'). Asking to
    end any other (a superuser's, an autovacuum worker's) would fail the whole statement;
    the server itself stops autovacuum for a rename or a drop."""
    await c.execute(
        text(
            "select pg_terminate_backend(a.pid) from pg_stat_activity a "
            "where a.datname = :n and a.pid <> pg_backend_pid() "
            "and a.backend_type = 'client backend' and a.usesysid is not null "
            "and ((select rolsuper from pg_roles where rolname = current_user) "
            "or (pg_has_role(a.usesysid, 'USAGE') "
            "and not (select rolsuper from pg_roles where oid = a.usesysid)))"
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


async def put_back(admin: AsyncEngine, old: str, live: str) -> None:
    """`old` becomes `live` again and takes connections: what a swap cut between its two
    renames left."""
    async with admin.connect() as c:
        await _rename(c, old, live)
        await c.execute(text(f"ALTER DATABASE {_ident(live)} ALLOW_CONNECTIONS true"))


async def reopen(admin: AsyncEngine, name: str) -> bool:
    """Lets `name` take connections again if it refuses them. True when it did."""
    async with admin.connect() as c:
        allowed = (
            await c.execute(
                text("select datallowconn from pg_database where datname = :n"), {"n": name}
            )
        ).scalar_one_or_none()
        if allowed is not False:
            return False
        await c.execute(text(f"ALTER DATABASE {_ident(name)} ALLOW_CONNECTIONS true"))
    return True


async def swap_back(admin: AsyncEngine, live: str, old: str, restored: str) -> None:
    """Undoes a `swap` whose restore can't finish: `old` is `live` again and takes connections
    (the swap closed it to them), and the restored database goes back to `restored`."""
    await swap(admin, live, old, restored)
    async with admin.connect() as c:
        await c.execute(text(f"ALTER DATABASE {_ident(live)} ALLOW_CONNECTIONS true"))


def leftovers_in(names: Iterable[str], live: str) -> list[str]:
    """Of `names`, what earlier restores left: `<live>_old_<stamp>` and `<live>_restore_<hex>`."""
    pattern = re.compile(
        rf"\A{re.escape(_stem(live))}_(?:old_[0-9]{{14}}|restore_[0-9a-f]{{12}})\Z"
    )
    return sorted(n for n in names if pattern.fullmatch(n))


async def leftovers(admin: AsyncEngine, live: str) -> list[str]:
    """What earlier restores left on the server (`leftovers_in`)."""
    async with admin.connect() as c:
        names = (await c.execute(text("select datname from pg_database"))).scalars().all()
    return leftovers_in(names, live)


def is_old(name: str) -> bool:
    return re.search(r"_old_[0-9]{14}\Z", name) is not None


def loader_roles_in(names: Iterable[str], live: str) -> list[str]:
    """Of `names`, the loader roles a restore of `live` makes: `<live>_loader_<hex>`."""
    pattern = re.compile(rf"\A{re.escape(_stem(live))}_loader_[0-9a-f]{{12}}\Z")
    return sorted(n for n in names if pattern.fullmatch(n))


async def leftover_roles(admin: AsyncEngine, live: str) -> list[str]:
    """Loader roles a crash left (`loader_roles_in`)."""
    async with admin.connect() as c:
        names = (await c.execute(text("select rolname from pg_roles"))).scalars().all()
    return loader_roles_in(names, live)


async def read_revision(url: str) -> str | None:
    """The Alembic revision of the database at `url`, or None when it holds no finpanel."""
    engine = _engine(url)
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


# What a database holds that runs code, or names it: the backup's must equal the live one's.
# Nothing in a system schema (pg_*, information_schema) is the backup's own: matched exactly, so
# `information_schema_x` is compared like any other schema.
_CATALOG = {
    "schemas": (
        "select n.nspname from pg_namespace n "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "relations": (
        "select n.nspname, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity "
        "from pg_class c join pg_namespace n on n.oid = c.relnamespace "
        "where c.relkind in ('r', 'p', 'v', 'm', 'f') "
        "and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "functions": (
        "select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), p.prokind, "
        "p.prosecdef, p.provolatile, p.proconfig::text, l.lanname, p.prosrc "
        "from pg_proc p join pg_namespace n on n.oid = p.pronamespace "
        "join pg_language l on l.oid = p.prolang "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "triggers": (
        "select n.nspname, c.relname, t.tgname, t.tgenabled, pg_get_triggerdef(t.oid) "
        "from pg_trigger t join pg_class c on c.oid = t.tgrelid "
        "join pg_namespace n on n.oid = c.relnamespace "
        "where not t.tgisinternal "
        "and n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "rules": (
        "select n.nspname, c.relname, r.rulename, r.ev_enabled, pg_get_ruledef(r.oid) "
        "from pg_rewrite r join pg_class c on c.oid = r.ev_class "
        "join pg_namespace n on n.oid = c.relnamespace "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "event_triggers": "select evtname, evtevent, evtfoid::regproc::text from pg_event_trigger",
    "extensions": "select extname from pg_extension",
    "defaults": (
        "select n.nspname, c.relname, a.attname, pg_get_expr(d.adbin, d.adrelid) "
        "from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum "
        "join pg_class c on c.oid = d.adrelid join pg_namespace n on n.oid = c.relnamespace "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    # A dump and reload parses a CHECK again, and its text comes back spelled differently
    # (`ARRAY[...]::text[]` as `ARRAY[(...)::text]`): `_calls` keeps what can run instead.
    # Each with its table (`-` for a domain's), so none moves to another under its name.
    "constraints": (
        "select n.nspname, con.conrelid::regclass::text, con.conname, con.contype, "
        "pg_get_constraintdef(con.oid) "
        "from pg_constraint con join pg_namespace n on n.oid = con.connamespace "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "operators": (
        "select n.nspname, o.oprname, o.oprcode::regproc::text, o.oprleft::regtype::text, "
        "o.oprright::regtype::text from pg_operator o "
        "join pg_namespace n on n.oid = o.oprnamespace "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    "types": (
        "select n.nspname, t.typname, t.typtype, t.typinput::regproc::text, "
        "t.typoutput::regproc::text from pg_type t join pg_namespace n on n.oid = t.typnamespace "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
    # 16384 is FirstNormalObjectId: below it, the server's own objects.
    "casts": (
        "select castsource::regtype::text, casttarget::regtype::text, castfunc::regproc::text, "
        "castcontext from pg_cast where castsource >= 16384 or casttarget >= 16384 "
        "or oid >= 16384"
    ),
    "policies": (
        "select n.nspname, c.relname, p.polname, p.polcmd, "
        "pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) "
        "from pg_policy p join pg_class c on c.oid = p.polrelid "
        "join pg_namespace n on n.oid = c.relnamespace "
        "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_'"
    ),
}


# A function call in deparsed SQL: a name, maybe schema-qualified or quoted, then "(".
_CALL = re.compile(r'((?:"[^"]+"|[A-Za-z_][\w$]*)(?:\.(?:"[^"]+"|[A-Za-z_][\w$]*))?)\(')


def _calls(definition: str) -> frozenset[str]:
    return frozenset(_CALL.findall(definition))


def _row(kind: str, row: tuple[Any, ...]) -> tuple[Any, ...]:
    if kind == "constraints":
        *names, definition = row
        return (*names, _calls(definition))
    return row


async def catalog(database_url: str) -> dict[str, frozenset[tuple[Any, ...]]]:
    """Every schema, relation, function, trigger and rule (with whether it is enabled), event
    trigger, extension, column default, constraint (with its table, by the functions it calls),
    operator, type, cast and policy outside the system schemas. It reads system catalogs only,
    with `pg_catalog` alone on the search path, so nothing the backup made runs."""
    engine = _pinned(database_url)
    try:
        async with engine.connect() as c:
            return {
                kind: frozenset(
                    _row(kind, tuple(row)) for row in (await c.execute(text(query))).all()
                )
                for kind, query in _CATALOG.items()
            }
    finally:
        await engine.dispose()


_COPY_IN = re.compile(rb"COPY .+ FROM stdin;\r?")
_OWNER = re.compile(rb"ALTER [A-Z ]+ .+ OWNER TO [^;]+;\r?")
_RESTRICT = (b"\\restrict ", b"\\unrestrict ")


class DumpFilter:
    """Line by line, between the decrypted dump and psql. Outside COPY data it drops pg_dump's
    own `\\restrict` / `\\unrestrict` pair (psql runs restricted under a key of finpanel's, which
    refuses a second one) and its `ALTER … OWNER TO …` lines (the loader role may not give
    away what it made; finpanel's role takes it all afterwards). COPY data passes untouched:
    there a line starting `\\r` is a carriage return. A line split across chunks is joined
    first."""

    def __init__(self) -> None:
        self._parts: list[bytes] = []
        self._size = 0
        self._copy = False

    def feed(self, data: bytes) -> bytes:
        """Raises LineTooLong as soon as a line, whole or in part, is over MAX_LINE_BYTES."""
        if b"\n" not in data:
            self._grow(len(data))
            self._parts.append(data)
            return b""
        head, *middle, tail = data.split(b"\n")
        self._grow(len(head))
        if any(len(line) > MAX_LINE_BYTES for line in middle):
            raise LineTooLong
        first = b"".join([*self._parts, head])
        self._parts, self._size = [], 0
        if tail:
            self._grow(len(tail))
            self._parts.append(tail)
        return b"".join(line + b"\n" for line in [first, *middle] if self._keep(line))

    def _grow(self, more: int) -> None:
        # Read at call time, so a test can lower it.
        self._size += more
        if self._size > MAX_LINE_BYTES:
            raise LineTooLong

    def finish(self) -> bytes:
        last = b"".join(self._parts)
        self._parts, self._size = [], 0
        return last if last and self._keep(last) else b""

    def _keep(self, line: bytes) -> bool:
        if self._copy:
            if line.rstrip(b"\r") == b"\\.":
                self._copy = False
            return True
        if line.startswith(_RESTRICT) or _OWNER.fullmatch(line):
            return False
        if _COPY_IN.fullmatch(line):
            self._copy = True
        return True


async def _filtered(chunks: AsyncIterator[bytes], key: str) -> AsyncGenerator[bytes, None]:
    yield f"\\restrict {key}\n".encode()
    lines = DumpFilter()
    async for chunk in chunks:
        if out := lines.feed(chunk):
            yield out
    if out := lines.finish():
        yield out


def error_detail(stderr: str) -> str:
    """psql's error lines, with every quoted value masked: what the api log may keep."""
    errors = (_QUOTED.sub('"…"', line) for line in stderr.splitlines() if _ERROR_LINE.search(line))
    return " | ".join(errors)[-300:]


async def load(binary: str, url: str, chunks: AsyncIterator[bytes]) -> None:
    """Feeds the decrypted SQL to psql against `url`, restricted and filtered (`DumpFilter`),
    stopping at the first error. Plaintext goes through psql's stdin only, never to disk.
    Raises LoadFailed, also for a line over MAX_LINE_BYTES; an error from `chunks` itself (a
    bad final block), or a cancellation (the restore's deadline), kills psql and propagates as
    it is."""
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
            async with contextlib.aclosing(_filtered(chunks, secrets.token_hex(32))) as stream:
                async for chunk in stream:
                    proc.stdin.write(chunk)
                    await proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError):
            pass  # psql stopped on an error: its exit code and stderr say which
        proc.stdin.close()
        code = await proc.wait()
        stderr = (await errors).decode(errors="replace")
    except LineTooLong:
        log.warning(
            "restore could not load the backup: a line is longer than finpanel loads",
            extra={"limit": MAX_LINE_BYTES},
        )
        raise LoadFailed(other_user=False) from None
    finally:
        if proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(proc.pid, signal.SIGKILL)
            await proc.wait()
        if not errors.done():
            errors.cancel()
    if code != 0:
        # The api's own log, through the redaction filter; never shown on the page.
        log.warning("restore could not load the backup", extra={"detail": error_detail(stderr)})
        raise LoadFailed(other_user=bool(_OTHER_USER.search(stderr)))
