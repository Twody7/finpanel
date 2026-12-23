"""finpanel's own database role (`modules/backup/dbrole.py`, the compose service db-init): the
api and worker log in as a role that is no superuser, and an install made before it existed
switches to it on its next start, with all its data."""

from __future__ import annotations

import asyncio
import base64
import logging
import stat
import subprocess
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

import asyncpg
import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from finpanel.core.db import make_engine
from finpanel.core.migrations import head_revision, run_migrations
from finpanel.modules.backup import dbrole, restore, scratch, startup
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import AppRole, PgTools, household_name, seed

MakeDb = Callable[[], Awaitable[str]]
SUPERUSER_ONLY = {
    "program": "COPY (SELECT 1) TO PROGRAM 'true'",
    "server_file": "SELECT pg_read_file('/etc/passwd')",
    "alter_system": "ALTER SYSTEM SET log_statement = 'all'",
    "superuser_role": "CREATE ROLE evil SUPERUSER",
    "predefined_role": "GRANT pg_execute_server_program TO CURRENT_USER",
    "untrusted_language": "CREATE FUNCTION evil() RETURNS int LANGUAGE c AS 'x', 'y'",
}


async def _scalar(url: str, query: str, **params: object) -> object:
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            return (await c.execute(text(query), params)).scalar_one_or_none()
    finally:
        await engine.dispose()


async def _sql(url: str, *statements: str) -> None:
    engine = make_engine(url)
    try:
        async with engine.begin() as c:
            for statement in statements:
                await c.execute(text(statement))
    finally:
        await engine.dispose()


async def _admin(url: str, *statements: str) -> None:
    admin = scratch.admin_engine(url)
    try:
        async with admin.connect() as c:
            for statement in statements:
                await c.execute(text(statement))
    finally:
        await admin.dispose()


async def _not_the_roles(url: str, role: str) -> list[str]:
    """Everything in the database's own schemas that `role` doesn't own."""
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            rows = await c.execute(
                text(
                    "select c.relname from pg_class c "
                    "join pg_namespace n on n.oid = c.relnamespace "
                    "where n.nspname = 'public' and pg_get_userbyid(c.relowner) <> :r "
                    "union all select p.proname from pg_proc p "
                    "where p.pronamespace = 'public'::regnamespace "
                    "and pg_get_userbyid(p.proowner) <> :r "
                    "union all select t.typname from pg_type t "
                    "where t.typnamespace = 'public'::regnamespace "
                    "and pg_get_userbyid(t.typowner) <> :r "
                    "union all select datname from pg_database "
                    "where datname = current_database() and pg_get_userbyid(datdba) <> :r"
                ),
                {"r": role},
            )
            return sorted(rows.scalars())
    finally:
        await engine.dispose()


async def _legacy(make_db: MakeDb) -> str:
    """An install from before the limited role: migrated and filled by the superuser, which
    owns every table, function and the database itself."""
    url = await make_db()
    await seed(url, MASTER_KEY)
    await _sql(url, "CREATE TYPE public.legacy_mood AS ENUM ('a')")
    return url


async def test_an_install_from_before_switches_with_all_its_data(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)

    assert make_url(app_url).username == app_role.name
    attributes = await _scalar(
        url,
        "select row(rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, "
        "rolcanlogin)::text from pg_roles where rolname = :r",
        r=app_role.name,
    )
    assert attributes == "(f,t,t,f,f,t)"
    assert await _not_the_roles(url, app_role.name) == []
    assert await household_name(app_url) == "Before"
    assert await _scalar(app_url, "select current_user") == app_role.name
    # It writes, runs finpanel's own SECURITY DEFINER function, and migrates.
    await _sql(app_url, "update household set name = 'Mine'")
    assert await _scalar(app_url, "select prune_audit_log(365)") == 0
    await asyncio.to_thread(run_migrations, app_url)
    assert await _scalar(app_url, "select version_num from alembic_version") == head_revision()


async def test_the_password_lives_in_a_private_file_and_never_in_the_log(
    restore_db: MakeDb, app_role: AppRole, caplog: pytest.LogCaptureFixture
) -> None:
    url = await _legacy(restore_db)
    await app_role.switch(url)
    password = app_role.password_file.read_text().strip()
    assert len(password) == 64
    assert stat.S_IMODE(app_role.password_file.stat().st_mode) == 0o600
    assert password not in caplog.text
    # The server keeps a SCRAM verifier, never the password itself.
    stored = await _scalar(
        url, "select rolpassword from pg_authid where rolname = :r", r=app_role.name
    )
    assert isinstance(stored, str) and stored.startswith("SCRAM-SHA-256$")
    assert password not in stored


async def test_running_it_again_changes_nothing(restore_db: MakeDb, app_role: AppRole) -> None:
    url = await _legacy(restore_db)
    first = await app_role.switch(url)
    stored = await _scalar(
        url, "select rolpassword from pg_authid where rolname = :r", r=app_role.name
    )
    again = await dbrole.ensure(
        url, scratch.with_role(url, app_role.name, None), app_role.password_file
    )
    assert again == dbrole.Switched(
        role=app_role.name, created=False, password_set=False, handed_over=[]
    )
    assert await app_role.switch(url) == first
    assert (
        await _scalar(url, "select rolpassword from pg_authid where rolname = :r", r=app_role.name)
        == stored
    )
    assert await household_name(first) == "Before"


async def test_a_lost_password_file_is_made_again_and_the_role_follows(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    url = await _legacy(restore_db)
    old = await app_role.switch(url)
    app_role.password_file.unlink()
    new = await app_role.switch(url)
    assert new != old
    assert await household_name(new) == "Before"
    with pytest.raises(asyncpg.InvalidPasswordError):
        await household_name(old)


async def test_what_a_superuser_made_since_is_handed_over_at_the_next_start(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    """A restore run as the superuser by hand (an old script, a psql prompt) leaves tables the
    app role can't read: the next start's db-init gives them to it."""
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    await _sql(url, "CREATE TABLE public.by_hand (id int)", "CREATE SEQUENCE public.by_hand_seq")
    with pytest.raises(DBAPIError):
        await _scalar(app_url, "select count(*) from by_hand")
    switched = await dbrole.ensure(
        url, scratch.with_role(url, app_role.name, None), app_role.password_file
    )
    assert switched.handed_over == [scratch.live_name(url)]
    assert await _scalar(app_url, "select count(*) from by_hand") == 0
    assert await _not_the_roles(url, app_role.name) == []


@pytest.mark.parametrize("attempt", sorted(SUPERUSER_ONLY))
async def test_the_app_role_is_no_superuser_and_cant_reach_past_the_database(
    restore_db: MakeDb, app_role: AppRole, attempt: str
) -> None:
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    assert (
        await _scalar(app_url, "select rolsuper from pg_roles where rolname = current_user")
        is False
    )
    with pytest.raises(DBAPIError):
        await _sql(app_url, SUPERUSER_ONLY[attempt])


async def test_the_app_role_cant_touch_the_superuser(restore_db: MakeDb, app_role: AppRole) -> None:
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    superuser = make_url(url).username
    with pytest.raises(DBAPIError):
        await _admin(app_url, f"ALTER ROLE \"{superuser}\" PASSWORD 'stolen'")
    with pytest.raises(DBAPIError):
        await _admin(app_url, f'GRANT "{superuser}" TO CURRENT_USER')


async def test_it_refuses_to_run_without_a_superuser(restore_db: MakeDb, app_role: AppRole) -> None:
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    with pytest.raises(dbrole.NotASuperuser):
        await dbrole.ensure(
            app_url, scratch.with_role(url, "other_app", None), app_role.password_file
        )


async def test_it_refuses_to_make_the_superuser_its_app_role(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    url = await _legacy(restore_db)
    superuser = make_url(url).username
    assert superuser is not None
    with pytest.raises(ValueError, match="superuser"):
        await dbrole.ensure(url, scratch.with_role(url, superuser, None), app_role.password_file)


async def test_a_replaced_database_from_before_goes_to_the_app_role_too(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    """A restore cut mid-swap before the upgrade leaves the data in a superuser's `_old_`
    database, closed to connections as the swap leaves it: db-init hands it over (and leaves it
    closed), so the api's start can put it back."""
    url = await _legacy(restore_db)
    live = scratch.live_name(url)
    old = f"{live}_old_20260101000000"
    await _admin(
        url,
        f'ALTER DATABASE "{live}" ALLOW_CONNECTIONS false',
        f'ALTER DATABASE "{live}" RENAME TO "{old}"',
    )
    switched = await dbrole.ensure(
        url, scratch.with_role(url, app_role.name, None), app_role.password_file
    )
    assert switched.handed_over == [old]
    admin = scratch.admin_engine(url)
    try:
        async with admin.connect() as c:
            allowed = await c.execute(
                text("select datallowconn from pg_database where datname = :n"), {"n": old}
            )
            assert allowed.scalar_one() is False
    finally:
        await admin.dispose()
    app_url = app_role.url(url)
    await startup.recover_live(app_url)
    assert await household_name(app_url) == "Before"
    assert await _not_the_roles(url, app_role.name) == []


async def test_a_closed_replaced_database_from_before_goes_at_the_next_start(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    """A restore that finished before the upgrade leaves the live database and the closed
    `_old_` one, both the superuser's: after db-init, the api's start (as the role) drops the
    `_old_` one and the scratch database and loader role a crash left too."""
    url = await _legacy(restore_db)
    live = scratch.live_name(url)
    old = f"{live}_old_20260101000000"
    stray = f"{live}_restore_{'0' * 12}"
    loader = scratch.loader_name(live)
    await _admin(
        url,
        f'CREATE DATABASE "{old}"',
        f'ALTER DATABASE "{old}" ALLOW_CONNECTIONS false',
        f'CREATE DATABASE "{stray}"',
        f'CREATE ROLE "{loader}"',
    )
    await dbrole.ensure(url, scratch.with_role(url, app_role.name, None), app_role.password_file)
    app_url = app_role.url(url)
    assert await restore.drop_leftovers(app_url, base64.b64decode(MASTER_KEY)) == [old, stray]
    admin = scratch.admin_engine(url)
    try:
        assert await scratch.leftovers(admin, live) == []
        assert await scratch.leftover_roles(admin, live) == []
    finally:
        await admin.dispose()


async def test_leftovers_go_past_one_that_cant(
    restore_db: MakeDb, app_role: AppRole, caplog: pytest.LogCaptureFixture
) -> None:
    """One leftover finpanel's role can't drop (a database of another owner) is logged, and the
    others still go."""
    url = await _legacy(restore_db)
    live = scratch.live_name(url)
    await dbrole.ensure(url, scratch.with_role(url, app_role.name, None), app_role.password_file)
    stuck = f"{live}_restore_{'0' * 12}"
    gone = f"{live}_restore_{'f' * 12}"
    other = f"other_{app_role.name}"
    await _admin(url, f'CREATE ROLE "{other}"', f'CREATE DATABASE "{stuck}" OWNER "{other}"')
    try:
        app_url = app_role.url(url)
        admin = scratch.admin_engine(app_url)
        try:
            await scratch.create(admin, gone)
        finally:
            await admin.dispose()
        with caplog.at_level(logging.WARNING, logger="finpanel.backup"):
            assert await restore.drop_leftovers(app_url, base64.b64decode(MASTER_KEY)) == [gone]
        # Only the leftover warnings: other loggers (db-init's hand-over) may write too.
        leftovers = [r for r in caplog.records if r.name == "finpanel.backup" and hasattr(r, "db")]
        assert [r.db for r in leftovers] == [stuck]
    finally:
        await _admin(url, f'DROP DATABASE IF EXISTS "{stuck}"', f'DROP ROLE IF EXISTS "{other}"')


async def test_a_leftover_that_wont_drop_logs_why_and_who_holds_it(
    restore_db: MakeDb, app_role: AppRole, caplog: pytest.LogCaptureFixture
) -> None:
    """A leftover finpanel's role owns, held open by a session the role may not end (the
    superuser's), stays: the warning carries the server's error and the sessions on it, so
    the next start's log says what kept it."""
    url = await _legacy(restore_db)
    live = scratch.live_name(url)
    await dbrole.ensure(url, scratch.with_role(url, app_role.name, None), app_role.password_file)
    app_url = app_role.url(url)
    held = f"{live}_restore_{'a' * 12}"
    admin = scratch.admin_engine(app_url)
    try:
        await scratch.create(admin, held)
    finally:
        await admin.dispose()
    holder = make_engine(scratch.with_database(url, held))
    try:
        async with holder.connect() as c:
            await c.execute(text("select 1"))
            with caplog.at_level(logging.WARNING, logger="finpanel.backup"):
                assert await restore.drop_leftovers(app_url, base64.b64decode(MASTER_KEY)) == []
        (record,) = [r for r in caplog.records if getattr(r, "db", None) == held]
        assert record.exc_info is not None
        assert "permission denied to terminate process" in str(record.exc_info[1])
        assert record.sessions == [make_url(url).username]
    finally:
        await holder.dispose()
        await _admin(url, f'DROP DATABASE IF EXISTS "{held}" WITH (FORCE)')


async def test_a_leftover_only_the_servers_own_process_holds_still_drops(
    restore_db: MakeDb, app_role: AppRole, monkeypatch: pytest.MonkeyPatch
) -> None:
    """PostgreSQL 16 refuses DROP ... WITH (FORCE) to a role that isn't superuser while an
    autovacuum worker is on the database, though a plain DROP ends autovacuum itself. Here a
    superuser's session gets FORCE's real refusal, then leaves, and the server is left
    reporting only its own process, as it does an autovacuum worker: the drop goes through."""
    url = await _legacy(restore_db)
    live = scratch.live_name(url)
    await dbrole.ensure(url, scratch.with_role(url, app_role.name, None), app_role.password_file)
    held = f"{live}_old_{'1' * 14}"
    admin = scratch.admin_engine(app_role.url(url))
    holder = make_engine(scratch.with_database(url, held))
    c: AsyncConnection | None = None
    seen = scratch.sessions

    async def the_server_alone(engine: AsyncEngine, name: str) -> list[str]:
        assert c is not None
        assert await seen(engine, name) == [make_url(url).username]
        await c.close()
        await holder.dispose()
        return [scratch.SERVER_PROCESS]

    try:
        await scratch.create(admin, held)
        c = await holder.connect()
        await c.execute(text("select 1"))
        monkeypatch.setattr(scratch, "sessions", the_server_alone)
        await scratch.drop(admin, held)
        assert not await scratch.exists(admin, held)
    finally:
        if c is not None:
            await c.close()
        await holder.dispose()
        await admin.dispose()
        await _admin(url, f'DROP DATABASE IF EXISTS "{held}" WITH (FORCE)')


async def test_two_runs_at_once_agree_on_one_password(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    url = await _legacy(restore_db)
    app = scratch.with_role(url, app_role.name, None)
    await asyncio.gather(*(dbrole.ensure(url, app, app_role.password_file) for _ in range(4)))
    assert await household_name(app_role.url(url)) == "Before"


async def test_a_table_held_by_a_running_old_api_fails_clearly_and_changes_nothing(
    restore_db: MakeDb, app_role: AppRole, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The old api or worker still runs while `docker compose up` starts db-init: a table it
    holds makes the hand-over wait, then stop with a message, leaving everything as it was."""
    monkeypatch.setattr(dbrole, "LOCK_TIMEOUT", "200ms")
    monkeypatch.setattr(dbrole, "HAND_OVER_TRIES", 2)
    url = await _legacy(restore_db)
    held = make_engine(url)
    try:
        async with held.begin() as old_api:
            await old_api.execute(text("lock table household in access share mode"))
            with pytest.raises(dbrole.DatabaseBusy, match="still running"):
                await dbrole.ensure(
                    url, scratch.with_role(url, app_role.name, None), app_role.password_file
                )
    finally:
        await held.dispose()
    assert await _not_the_roles(url, app_role.name) != []
    assert await app_role.switch(url)
    assert await _not_the_roles(url, app_role.name) == []


async def test_memberships_finpanel_did_not_give_are_taken_back(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    loader = scratch.loader_name(scratch.live_name(url))
    await _admin(
        url,
        f'GRANT pg_read_server_files TO "{app_role.name}"',
        f'CREATE ROLE "{loader}"',
        f'GRANT "{loader}" TO "{app_role.name}"',
    )
    await app_role.switch(url)
    with pytest.raises(DBAPIError):
        await _sql(app_url, SUPERUSER_ONLY["server_file"])
    member_of = await _scalar(
        url,
        "select string_agg(g.rolname, ',') from pg_auth_members m "
        "join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member "
        "where u.rolname = :r",
        r=app_role.name,
    )
    assert member_of == loader
    await _admin(url, f'DROP ROLE "{loader}"')


def test_a_failed_statement_never_shows_the_verifier(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    verifier = "SCRAM-SHA-256$4096:c2FsdA==$c3RvcmVk:c2VydmVy"

    async def failing(*args: object, **kwargs: object) -> dbrole.Switched:
        raise DBAPIError(f"ALTER ROLE x PASSWORD '{verifier}'", None, Exception("boom"))

    monkeypatch.setattr(dbrole, "ensure", failing)
    _db_init_env(monkeypatch, tmp_path)
    with pytest.raises(SystemExit) as stopped:
        dbrole.main()
    assert "c3RvcmVk" not in str(stopped.value) and "c3RvcmVk" not in caplog.text
    assert "boom" in str(stopped.value)


def test_a_key_data_volume_finpanel_cant_write_says_how_to_fix_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    folder = tmp_path / "keydata"
    folder.mkdir(mode=0o500)
    _db_init_env(monkeypatch, tmp_path, folder / "database.password")
    try:
        with pytest.raises(SystemExit) as stopped:
            dbrole.main()
    finally:
        folder.chmod(0o700)
    message = str(stopped.value)
    assert str(folder / "database.password") in message and "chown" in message
    assert "Traceback" not in message


def _db_init_env(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, password_file: Path | None = None
) -> None:
    monkeypatch.setenv("FINPANEL_DB_SUPERUSER_URL", "postgresql+asyncpg://su:pw@127.0.0.1:1/db")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://finpanel_app@127.0.0.1:1/db")
    monkeypatch.setenv(
        "FINPANEL_DATABASE_PASSWORD_FILE", str(password_file or tmp_path / "database.password")
    )


async def test_the_command_line_reads_its_urls_from_the_environment(
    restore_db: MakeDb, app_role: AppRole, tmp_path: Path
) -> None:
    url = await _legacy(restore_db)
    env = {
        "FINPANEL_DB_SUPERUSER_URL": url,
        "DATABASE_URL": scratch.with_role(url, app_role.name, None),
        "FINPANEL_DATABASE_PASSWORD_FILE": str(app_role.password_file),
        "PATH": "/usr/bin:/bin",
    }
    done = await asyncio.to_thread(
        subprocess.run,
        [sys.executable, "-m", "finpanel.modules.backup.dbrole"],
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    password = app_role.password_file.read_text().strip()
    assert password not in done.stdout + done.stderr
    assert await household_name(app_role.url(url)) == "Before"


def test_the_entrypoint_runs_db_init() -> None:
    entrypoint = Path(__file__).resolve().parents[3] / "entrypoint.sh"
    assert "db-init)" in entrypoint.read_text()
    assert "finpanel.modules.backup.dbrole" in entrypoint.read_text()


# --- the in-app restore, run by the limited role ---------------------------------------------


async def test_a_backup_from_before_restores_as_the_limited_role(
    restore_db: MakeDb, pg_tools: PgTools, app_role: AppRole, tmp_path: Path
) -> None:
    """A backup taken while the superuser owned everything (its OWNER TO lines name it)
    restores with the app role, which then owns every object; the replaced database and the
    loader role go at the next start, as that role still."""
    from tests.modules.backup.conftest import take_backup
    from tests.modules.backup.test_restore import KEY_A, _restore

    url = await _legacy(restore_db)
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    app_url = await app_role.switch(url)
    await _sql(app_url, "update household set name = 'After'")

    outcome = await _restore(app_url, files, pg_tools, tmp_path / "data")
    assert outcome == restore.Outcome("restarting", "generated")
    assert await household_name(app_url) == "Before"
    assert await _not_the_roles(url, app_role.name) == []
    assert await restore.drop_leftovers(app_url, base64.b64decode(KEY_A)) != []
    admin = scratch.admin_engine(url)
    try:
        assert await scratch.leftovers(admin, scratch.live_name(url)) == []
        assert await scratch.leftover_roles(admin, scratch.live_name(url)) == []
    finally:
        await admin.dispose()


async def test_the_limited_roles_own_backup_restores_and_a_crafted_one_cant_run_programs(
    restore_db: MakeDb,
    pg_tools: PgTools,
    app_role: AppRole,
    tmp_path: Path,
    pg_container: object,
) -> None:
    from tests.modules.backup.conftest import take_backup
    from tests.modules.backup.test_restore import (
        KEY_A,
        _craft,
        _exists_in_db_container,
        _refused,
        _restore,
    )

    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    # The safety copy and every automatic backup are pg_dump run as the app role.
    files = await take_backup(app_url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    await _sql(app_url, "update household set name = 'After'")

    mark = "/tmp/finpanel-pwned-app-role"  # noqa: S108
    crafted = _craft(
        files, lambda sql: f"COPY (SELECT 1) TO PROGRAM 'touch {mark}';\n".encode() + sql
    )
    refusal = await _refused(_restore(app_url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "load_failed"
    assert not _exists_in_db_container(pg_container, mark)  # type: ignore[arg-type]
    assert await household_name(app_url) == "After"

    await _restore(app_url, files, pg_tools, tmp_path / "data")
    assert await household_name(app_url) == "Before"
    assert await _not_the_roles(url, app_role.name) == []


async def test_ending_sessions_skips_those_the_app_role_may_not_end(
    restore_db: MakeDb, app_role: AppRole
) -> None:
    """A superuser's session (an operator's psql, an autovacuum worker) can't be ended by the
    app role: the swap leaves it, rather than failing on it."""
    url = await _legacy(restore_db)
    app_url = await app_role.switch(url)
    held = make_engine(url)
    try:
        async with held.connect() as superuser_session:
            pid = (await superuser_session.execute(text("select pg_backend_pid()"))).scalar_one()
            admin = scratch.admin_engine(app_url)
            try:
                async with admin.connect() as c:
                    await scratch._terminate(c, scratch.live_name(url))
            finally:
                await admin.dispose()
            assert (
                await superuser_session.execute(text("select pg_backend_pid()"))
            ).scalar_one() == pid
    finally:
        await held.dispose()


def test_an_empty_database_message_still_ends_in_a_plain_exit(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    async def failing(*args: object, **kwargs: object) -> dbrole.Switched:
        raise DBAPIError("ALTER ROLE x PASSWORD 'SCRAM-SHA-256$4096:a$b:c'", None, Exception(""))

    monkeypatch.setattr(dbrole, "ensure", failing)
    _db_init_env(monkeypatch, tmp_path)
    with pytest.raises(SystemExit) as stopped:
        dbrole.main()
    assert "refused a step" in str(stopped.value)
    assert stopped.value.__suppress_context__


def test_a_deadlock_during_the_hand_over_is_tried_again() -> None:
    class DeadlockError(Exception):
        sqlstate = "40P01"

    assert dbrole._retryable(DBAPIError("ALTER TABLE x", None, DeadlockError("deadlock detected")))
    assert not dbrole._retryable(DBAPIError("ALTER TABLE x", None, Exception("syntax error")))


def test_a_password_file_finpanel_cant_read_says_how_to_fix_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    secret = tmp_path / "database.password"
    secret.write_text("x\n")
    secret.chmod(0o000)
    _db_init_env(monkeypatch, tmp_path, secret)
    try:
        with pytest.raises(SystemExit) as stopped:
            dbrole.main()
    finally:
        secret.chmod(0o600)
    assert str(secret) in str(stopped.value) and "chown" in str(stopped.value)
