"""finpanel's own database role, which the api, the worker and the backup tool log in as.

The postgres image makes one role at its first start, `POSTGRES_USER`, and makes it the
server's superuser (it can't be anything else: PostgreSQL refuses to take the attribute from
that first role). A superuser runs `COPY … TO PROGRAM`, reads the server's files and changes
any database, so a query finpanel didn't mean to run, or a trigger smuggled in through a
backup, would reach well past finpanel's data. So finpanel logs in as a role of its own
(`DATABASE_URL`'s user, `finpanel_app` in docker-compose.yml), with only what it needs:

- LOGIN, NOSUPERUSER, NOREPLICATION, NOBYPASSRLS;
- CREATEDB and CREATEROLE, for a restore from the browser (scratch.py): its scratch database
  and the loader role that loads the backup into it. Since PostgreSQL 16, a role's CREATEROLE
  reaches only the roles it created itself, and it can't give any role what it lacks;
- the live database and everything in it, so it migrates, and renames the database in a swap.

`ensure` makes it so, as the superuser, and is what the compose service db-init runs before
the api starts (`docker compose up` runs it again each time, also while the api runs). Each
step checks first, so a second run changes nothing, and a run cut short is finished by the
next:
1. the role's password: the file at `FINPANEL_DATABASE_PASSWORD_FILE` (on the key-data volume,
   mode 0600, finpanel's own user), else a new random one written there first;
2. the role, created or brought back to the attributes above, its password set only when the
   server's verifier doesn't match the file (as a SCRAM verifier, never the password itself);
3. in the live database, everything a superuser owns (tables, views, sequences, functions,
   types, schemas: an install from before this role, or a restore run by hand as the
   superuser) is handed to the role in one transaction, then the database itself;
4. the same for a superuser's `<db>_old_…` / `<db>_restore_…` databases (what a restore cut
   short before the upgrade left: the api's start puts back or drops them as the role), and
   loader roles a superuser created are put in the role's hands (ADMIN) so it can drop them.
   A restore the role runs makes none of those as a superuser, so a run never touches one in
   progress.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import hmac
import logging
import os
import re
import secrets
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from finpanel.modules.backup import scratch

log = logging.getLogger("finpanel.dbrole")

ATTRIBUTES = "LOGIN NOSUPERUSER CREATEDB CREATEROLE INHERIT NOREPLICATION NOBYPASSRLS"
_SCRAM = re.compile(r"SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)")
# What a database holds outside the system schemas, and who owns it. A sequence a column owns
# (serial, identity) follows its table; so do indexes and a table's row type.
_SUPERUSER_OWNED = (
    "select 'SCHEMA', quote_ident(n.nspname) from pg_namespace n "
    "join pg_roles r on r.oid = n.nspowner and r.rolsuper "
    "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' "
    "union all "
    "select case c.relkind when 'S' then 'SEQUENCE' when 'v' then 'VIEW' "
    "when 'm' then 'MATERIALIZED VIEW' when 'f' then 'FOREIGN TABLE' else 'TABLE' end, "
    "c.oid::regclass::text from pg_class c "
    "join pg_roles r on r.oid = c.relowner and r.rolsuper "
    "join pg_namespace n on n.oid = c.relnamespace "
    "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' "
    "and c.relkind in ('r','p','v','m','f','S') "
    "and not exists (select 1 from pg_depend d where d.classid = 'pg_class'::regclass "
    "and d.objid = c.oid and (d.deptype = 'e' or (d.deptype in ('a','i') "
    "and d.refclassid = 'pg_class'::regclass))) "
    "union all "
    "select 'ROUTINE', p.oid::regprocedure::text from pg_proc p "
    "join pg_roles r on r.oid = p.proowner and r.rolsuper "
    "join pg_namespace n on n.oid = p.pronamespace "
    "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' "
    "and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass "
    "and d.objid = p.oid and d.deptype = 'e') "
    "union all "
    "select case t.typtype when 'd' then 'DOMAIN' else 'TYPE' end, t.oid::regtype::text "
    "from pg_type t join pg_roles r on r.oid = t.typowner and r.rolsuper "
    "join pg_namespace n on n.oid = t.typnamespace "
    "where n.nspname <> 'information_schema' and n.nspname !~ '^pg_' "
    "and t.typtype in ('b','c','d','e','r') "
    "and (t.typrelid = 0 or (select relkind from pg_class where oid = t.typrelid) = 'c') "
    "and not (t.typcategory = 'A' and t.typelem <> 0) "
    "and not exists (select 1 from pg_depend d where d.classid = 'pg_type'::regclass "
    "and d.objid = t.oid and d.deptype = 'e')"
)


class NotASuperuser(Exception):  # noqa: N818 - named for what the operator must fix
    """The superuser URL logs in as a role that isn't one."""


@dataclass(frozen=True)
class Switched:
    role: str
    # The role didn't exist before this run.
    created: bool
    # Its password was (re)set from the file.
    password_set: bool
    # Databases this run handed (or handed objects of) to the role.
    handed_over: list[str] = field(default_factory=list)


def verifier_matches(verifier: str | None, password: str) -> bool:
    match = _SCRAM.fullmatch(verifier or "")
    if match is None:
        return False
    iterations, salt = int(match.group(1)), base64.b64decode(match.group(2))
    expected = scratch.scram_verifier(password, salt=salt, iterations=iterations)
    return hmac.compare_digest(expected, verifier or "")


def read_or_make_password(path: Path) -> str:
    """The password in `path`, else a new random one written there first: a private file
    (0600), written under another name, synced and renamed, so a cut run leaves either no file
    or a whole one."""
    try:
        password = path.read_text().strip()
    except FileNotFoundError:
        password = ""
    if password:
        return password
    password = secrets.token_hex(32)
    partial = path.with_name(f".{path.name}.{secrets.token_hex(4)}.partial")
    fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.write(fd, f"{password}\n".encode())
        os.fsync(fd)
    finally:
        os.close(fd)
    try:
        os.replace(partial, path)
    except BaseException:
        with contextlib.suppress(OSError):
            partial.unlink()
        raise
    dir_fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(dir_fd)
    finally:
        os.close(dir_fd)
    log.info("generated the password of finpanel's database role", extra={"file": str(path)})
    return password


def _ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _engine(url: str, **kw: Any) -> AsyncEngine:
    return create_async_engine(url, poolclass=NullPool, **kw)


async def _ensure_role(c: AsyncConnection, role: str, password: str) -> tuple[bool, bool]:
    row = (
        await c.execute(
            text(
                "select r.rolpassword, r.rolsuper, r.rolcreatedb, r.rolcreaterole, "
                "r.rolinherit, r.rolreplication, r.rolbypassrls, r.rolcanlogin "
                "from pg_authid r where r.rolname = :r"
            ),
            {"r": role},
        )
    ).one_or_none()
    if row is None:
        # As the driver's own SQL: text() would read the verifier's colons as parameters.
        await c.exec_driver_sql(
            f"CREATE ROLE {_ident(role)} {ATTRIBUTES} PASSWORD '{scratch.scram_verifier(password)}'"
        )
        log.info("created finpanel's database role", extra={"role": role})
        return True, True
    stored, *attributes = row
    if tuple(attributes) != (False, True, True, True, False, False, True):
        await c.exec_driver_sql(f"ALTER ROLE {_ident(role)} {ATTRIBUTES}")
        log.warning("set finpanel's database role's attributes back", extra={"role": role})
    if verifier_matches(stored, password):
        return False, False
    await c.exec_driver_sql(
        f"ALTER ROLE {_ident(role)} PASSWORD '{scratch.scram_verifier(password)}'"
    )
    log.info("set the password of finpanel's database role from its file", extra={"role": role})
    return False, True


async def _hand_over_objects(url: str, role: str) -> int:
    """Hands what a superuser owns in the database at `url` to `role`, in one transaction."""
    engine = _engine(url, connect_args={"server_settings": {"search_path": "pg_catalog"}})
    try:
        async with engine.begin() as c:
            owned = (await c.execute(text(_SUPERUSER_OWNED))).all()
            for kind, name in owned:
                # Both are the catalog's own quoting (quote_ident, ::regclass, ::regprocedure,
                # ::regtype): never anything a person typed.
                await c.execute(text(f"ALTER {kind} {name} OWNER TO {_ident(role)}"))
            return len(owned)
    finally:
        await engine.dispose()


async def _databases(c: AsyncConnection, live: str) -> list[tuple[str, str, bool, bool]]:
    """(name, owner, whether a superuser owns it, whether it takes connections) for the live
    database and what earlier restores left."""
    rows = (
        await c.execute(
            text(
                "select d.datname, r.rolname, r.rolsuper, d.datallowconn from pg_database d "
                "join pg_roles r on r.oid = d.datdba"
            )
        )
    ).all()
    left = set(scratch.leftovers_in([row[0] for row in rows], live))
    return [
        (name, owner, superuser, allowed)
        for name, owner, superuser, allowed in rows
        if name == live or name in left
    ]


async def ensure(superuser_url: str, app_url: str, password_file: Path) -> Switched:
    """See the module docstring. `superuser_url` logs in as the server's superuser, `app_url`
    names the role (its user) and the live database; its password, if any, is ignored."""
    target = make_url(app_url)
    role, live = target.username, target.database
    superuser = make_url(superuser_url).username
    if not role or not live:
        raise ValueError("DATABASE_URL names no user or no database")
    if role == superuser:
        raise ValueError(
            "DATABASE_URL's user is the superuser: finpanel's database role must be another"
        )
    admin = scratch.admin_engine(superuser_url)
    try:
        async with admin.connect() as c:
            is_super = (
                await c.execute(text("select rolsuper from pg_roles where rolname = current_user"))
            ).scalar_one_or_none()
            if not is_super:
                raise NotASuperuser(
                    "the database's superuser is needed to set up finpanel's database role: "
                    "check POSTGRES_USER and POSTGRES_PASSWORD in .env"
                )
        password = await asyncio.to_thread(read_or_make_password, password_file)
        async with admin.connect() as c:
            created, password_set = await _ensure_role(c, role, password)
            databases = await _databases(c, live)
        handed: list[str] = []
        for name, owner, superuser_owned, allowed in databases:
            if name != live and not superuser_owned:
                continue  # one of the role's own restores, maybe still running
            if not allowed:
                # Closed by a swap: the api's start opens it (recover_live), the next run here
                # hands it over.
                log.warning("a database refuses connections: left as it is", extra={"db": name})
                continue
            moved = await _hand_over_objects(scratch.with_database(superuser_url, name), role)
            if owner != role:
                async with admin.connect() as c:
                    await c.execute(text(f"ALTER DATABASE {_ident(name)} OWNER TO {_ident(role)}"))
            if moved or owner != role:
                handed.append(name)
                log.info(
                    "handed a database to finpanel's database role",
                    extra={"db": name, "objects": moved, "role": role},
                )
        async with admin.connect() as c:
            for loader in await scratch.leftover_roles(admin, live):
                held = (
                    await c.execute(
                        text(
                            "select 1 from pg_auth_members m "
                            "join pg_roles g on g.oid = m.roleid "
                            "join pg_roles u on u.oid = m.member "
                            "where g.rolname = :g and u.rolname = :u and m.admin_option"
                        ),
                        {"g": loader, "u": role},
                    )
                ).scalar_one_or_none()
                if held is None:
                    await c.execute(
                        text(
                            f"GRANT {_ident(loader)} TO {_ident(role)} "
                            "WITH ADMIN TRUE, INHERIT TRUE, SET TRUE"
                        )
                    )
    finally:
        await admin.dispose()
    return Switched(role=role, created=created, password_set=password_set, handed_over=handed)


def main() -> None:
    """db-init: `FINPANEL_DB_SUPERUSER_URL` (the superuser), `DATABASE_URL` (finpanel's role
    and database, no password) and `FINPANEL_DATABASE_PASSWORD_FILE`."""
    from finpanel.core.logging import configure_logging

    configure_logging(os.environ.get("FINPANEL_LOG_LEVEL", "INFO"))
    try:
        superuser_url = os.environ["FINPANEL_DB_SUPERUSER_URL"]
        app_url = os.environ["DATABASE_URL"]
        password_file = Path(os.environ["FINPANEL_DATABASE_PASSWORD_FILE"])
    except KeyError as missing:
        raise SystemExit(f"db-init needs {missing.args[0]}") from None
    try:
        switched = asyncio.run(ensure(superuser_url, app_url, password_file))
    except (NotASuperuser, ValueError) as exc:
        raise SystemExit(f"db-init: {exc}") from None
    log.info(
        "finpanel's database role is ready",
        extra={
            "role": switched.role,
            "new_role": switched.created,
            "handed_over": switched.handed_over,
        },
    )


if __name__ == "__main__":
    main()
