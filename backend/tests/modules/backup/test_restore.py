from __future__ import annotations

import asyncio
import base64
import logging
import secrets
import stat
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import anyio
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from testcontainers.postgres import PostgresContainer

from finpanel.core import master_key, migrations, restore_gate
from finpanel.core.audit import AuditLog
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.master_key import MasterKey
from finpanel.core.migrations import _config, head_revision
from finpanel.modules.auth.models import Session
from finpanel.modules.backup import fileformat, offsite, restore, scratch, startup
from finpanel.modules.backup import service as backup_service
from finpanel.modules.backup.restore import RestoreFiles, RestoreRefused
from finpanel.modules.gdrive import service as gdrive_service
from finpanel.modules.household.models import Household
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.worker.runner import poll_queued
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import (
    PgTools,
    decrypt,
    fake_pg_dump,
    household_name,
    instant_gate,
    job_ctx,
    restore_settings,
    seed,
    take_backup,
)

KEY_A = MASTER_KEY
KEY_B = base64.b64encode(b"\x02" * 32).decode()
KEY_C = base64.b64encode(b"\x03" * 32).decode()
MakeDb = Callable[[], Awaitable[str]]


async def _sql(url: str, statement: str) -> None:
    engine = make_engine(url)
    try:
        async with engine.begin() as c:
            await c.execute(text(statement))
    finally:
        await engine.dispose()


async def _scalar(url: str, query: str) -> object:
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            return (await c.execute(text(query))).scalar_one_or_none()
    finally:
        await engine.dispose()


async def _databases(url: str) -> list[str]:
    admin = scratch.admin_engine(url)
    try:
        return await scratch.leftovers(admin, scratch.live_name(url))
    finally:
        await admin.dispose()


async def _roles(url: str) -> list[str]:
    admin = scratch.admin_engine(url)
    try:
        return await scratch.leftover_roles(admin, scratch.live_name(url))
    finally:
        await admin.dispose()


async def _ready(
    make_db: MakeDb, pg_tools: PgTools, tmp_path: Path, **seed_kw: str
) -> tuple[str, RestoreFiles]:
    """A seeded database, its backup under KEY_A, and the live data changed afterwards."""
    url = await make_db()
    await seed(url, seed_kw.get("data_key", KEY_A))
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    await _sql(url, "update household set name = 'After'")
    return url, files


async def _restore(
    url: str,
    files: RestoreFiles,
    pg_tools: PgTools,
    data_dir: Path,
    *,
    key: str = KEY_A,
    current: MasterKey | None = None,
    gate: restore.Gate = instant_gate,
    safety: restore.Safety | None = None,
    **extra: Any,
) -> restore.Outcome:
    return await restore.restore(
        files,
        key,
        settings=restore_settings(url, data_dir, pg_tools.psql),
        current=current or MasterKey(base64.b64decode(KEY_A), "generated"),
        engine=make_engine(url),
        gate=gate,
        safety=safety,
        via="admin",
        **extra,
    )


def _craft(files: RestoreFiles, change: Callable[[bytes], bytes]) -> RestoreFiles:
    """`files` decrypted, changed and encrypted again under KEY_A, with a matching .hmac: what
    anyone who chooses the key can make."""
    password = fileformat.password_for(KEY_A)
    sql = change(decrypt(password, files.backup.read_bytes()))
    enc = fileformat.Encryptor(password)
    folder = files.backup.parent / f"crafted-{secrets.token_hex(3)}"
    folder.mkdir()
    name = "finpanel-manual-20261019-120000.sql.enc"
    (folder / name).write_bytes(enc.update(sql) + enc.finish())
    (folder / f"{name}.hmac").write_bytes(enc.sidecar())
    return RestoreFiles(folder / name, folder / f"{name}.hmac", name)


def _before_first_copy(statement: str) -> Callable[[bytes], bytes]:
    def change(sql: bytes) -> bytes:
        at = sql.index(b"\nCOPY ") + 1
        return sql[:at] + statement.encode() + sql[at:]

    return change


async def test_a_backup_comes_back_whole_in_place_of_the_live_database(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    outcome = await _restore(url, files, pg_tools, data)
    assert outcome == restore.Outcome("restarting", "generated")
    assert await household_name(url) == "Before"
    engine = make_engine(url)
    async with make_session_factory(engine)() as s:
        keys = DataKeyProvider(base64.b64decode(KEY_A))
        assert (
            await SettingsService(s, keys).get("pricing.coingecko.api_key") == "invented-key-1234"
        )
        assert (await s.execute(select(func.count()).select_from(Session))).scalar_one() == 0
        audit = (
            await s.execute(
                select(AuditLog.target_id, AuditLog.metadata_).where(
                    AuditLog.action == "backup.restored"
                )
            )
        ).one()
        assert audit[0] == files.name and audit[1]["via"] == "admin"
    await engine.dispose()
    assert not restore_gate.is_raised(data)
    left = await _databases(url)
    assert len(left) == 1 and "_old_" in left[0]
    assert await _roles(url) == []


async def test_the_restored_audit_line_names_who_restored_and_from_where(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    # S3-9: backup.restore_started is written to the database the restore swaps away, so the
    # live audit log must say who restored, and from which address, on its own line.
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    who = uuid.uuid4()
    await _restore(
        url, files, pg_tools, tmp_path / "data", by=restore.Actor(who, "dave", "203.0.113.9")
    )
    engine = make_engine(url)
    async with make_session_factory(engine)() as s:
        row = (
            await s.execute(
                select(AuditLog.actor_user_id, AuditLog.ip, AuditLog.metadata_).where(
                    AuditLog.action == "backup.restored"
                )
            )
        ).one()
    await engine.dispose()
    assert row[0] == who and str(row[1]) == "203.0.113.9" and row[2]["by"] == "dave"


async def test_a_generated_key_is_replaced_by_the_backups(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    data.mkdir()
    (data / "master.key").write_text(KEY_B + "\n")
    await _restore(
        url, files, pg_tools, data, current=MasterKey(base64.b64decode(KEY_B), "generated")
    )
    settings = restore_settings(url, data, pg_tools.psql)
    adopted = master_key.resolve(settings, create=False)
    assert adopted.encoded == KEY_A
    assert stat.S_IMODE((data / "master.key").stat().st_mode) == 0o600
    assert not (data / master_key.STAGED_FILENAME).exists()
    # The key now on disk opens the restored secrets.
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            keys = DataKeyProvider(adopted.key)
            secret = await SettingsService(s, keys).get("pricing.coingecko.api_key")
    finally:
        await engine.dispose()
    assert secret == "invented-key-1234"


async def test_an_env_key_that_differs_asks_for_a_restart_and_writes_no_key_file(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    """Review Focus 3."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    outcome = await _restore(
        url, files, pg_tools, data, current=MasterKey(base64.b64decode(KEY_B), "env")
    )
    assert outcome == restore.Outcome("restart_required", "env")
    assert await household_name(url) == "Before"
    assert not (data / "master.key").exists()
    assert not (data / master_key.STAGED_FILENAME).exists()
    # The worker stays parked until finpanel restarts with the right key.
    assert restore_gate.is_raised(data)


async def test_the_same_env_key_restarts_normally(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    outcome = await _restore(
        url, files, pg_tools, data, current=MasterKey(base64.b64decode(KEY_A), "env")
    )
    assert outcome == restore.Outcome("restarting", "env")
    assert not restore_gate.is_raised(data) and not (data / "master.key").exists()


async def _refused(coro: Awaitable[object]) -> RestoreRefused:
    with pytest.raises(RestoreRefused) as caught:
        await coro
    return caught.value


async def _untouched(url: str, data: Path) -> None:
    assert await household_name(url) == "After"
    assert [n for n in await _databases(url) if "_restore_" in n] == []
    assert not restore_gate.is_raised(data)
    assert not (data / master_key.STAGED_FILENAME).exists()
    assert await _roles(url) == []


async def test_the_wrong_key_changes_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    refusal = await _refused(_restore(url, files, pg_tools, data, key=KEY_B))
    assert (refusal.reason, refusal.message) == ("wrong_key", restore.WRONG_KEY)
    await _untouched(url, data)


async def test_a_changed_byte_reads_as_the_wrong_key_or_damage(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = bytearray(files.backup.read_bytes())
    data[len(data) // 2] ^= 1
    files.backup.write_bytes(bytes(data))
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data"))
    assert refusal.reason == "wrong_key"


@pytest.mark.parametrize(
    ("swap", "key", "reason"),
    [(True, KEY_A, "not_a_backup"), (False, "not a key", "not_a_key")],
)
async def test_files_or_a_key_that_arent_what_they_should_be(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, swap: bool, key: str, reason: str
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    if swap:
        files = RestoreFiles(files.sidecar, files.backup, files.name)
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data", key=key))
    assert refusal.reason == reason
    await _untouched(url, tmp_path / "data")


async def test_a_backup_from_a_newer_finpanel_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url = await restore_db()
    await seed(url, KEY_A)
    await _sql(url, "update alembic_version set version_num = '9999'")
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    await _sql(url, "update household set name = 'After'")
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data"))
    assert (refusal.reason, refusal.status, refusal.message) == ("newer", 409, restore.NEWER)
    await _untouched(url, tmp_path / "data")


async def test_a_backup_from_an_older_finpanel_is_brought_up_to_date(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    from alembic import command

    url = await restore_db()
    await seed(url, KEY_A)
    await asyncio.to_thread(command.downgrade, _config(url), "0007")
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    # The install restoring it runs this release: its own database is at head.
    await asyncio.to_thread(migrations.run_migrations, url)
    await _restore(url, files, pg_tools, tmp_path / "data")
    assert await _scalar(url, "select version_num from alembic_version") == head_revision()
    assert await household_name(url) == "Before"


async def test_a_data_key_the_key_doesnt_open_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path, data_key=KEY_C)
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data"))
    assert (refusal.reason, refusal.message) == ("key_mismatch", restore.KEY_MISMATCH)
    await _untouched(url, tmp_path / "data")


async def test_a_second_restore_while_one_runs_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    """Review Focus 2: two clicks, one swap."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    entered, release = asyncio.Event(), asyncio.Event()

    async def slow_gate(seconds: float) -> bool:
        assert restore_gate.is_raised(tmp_path / "data")
        entered.set()
        await release.wait()
        return True

    first = asyncio.create_task(_restore(url, files, pg_tools, tmp_path / "data", gate=slow_gate))
    await asyncio.wait_for(entered.wait(), 120)
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data"))
    assert (refusal.reason, refusal.status) == ("running", 409)
    release.set()
    assert (await first).state == "restarting"
    assert len([n for n in await _databases(url) if "_old_" in n]) == 1


async def test_a_worker_that_never_parks_refuses_and_changes_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    """Review Focus 1: no swap under a running sync."""

    async def busy(seconds: float) -> bool:
        return False

    url, files = await _ready(restore_db, pg_tools, tmp_path)
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data", gate=busy))
    assert (refusal.reason, refusal.status, refusal.message) == (
        "worker_busy",
        409,
        restore.WORKER_BUSY,
    )
    await _untouched(url, tmp_path / "data")


async def test_a_failed_safety_backup_stops_before_anything(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    async def failing(seconds: float) -> None:
        raise RestoreRefused("safety_failed", "invented", 409)

    url, files = await _ready(restore_db, pg_tools, tmp_path)
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data", safety=failing))
    assert refusal.reason == "safety_failed"
    await _untouched(url, tmp_path / "data")


async def test_a_backup_made_under_another_database_user_says_which_setting_to_change(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    psql = fake_pg_dump(
        tmp_path / "fakepsql",
        "cat >/dev/null\necho 'ERROR:  role \"olduser\" does not exist' >&2\nexit 3",
    )
    tools = PgTools(psql=psql, pg_dump=pg_tools.pg_dump)
    refusal = await _refused(_restore(url, files, tools, tmp_path / "data"))
    assert (refusal.reason, refusal.message) == ("other_user", restore.OTHER_USER)
    await _untouched(url, tmp_path / "data")


async def test_the_safety_backup_waits_for_the_worker_and_reports_its_failure(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    good = job_ctx(app, folder, fake_pg_dump(tmp_path / "ok", "printf 'SELECT 1;\\n'"))
    run = restore.safety_backup(app.state.session_factory, poll=0.05)
    task = asyncio.create_task(run(10.0))
    await asyncio.sleep(0.1)
    assert await poll_queued(good) == 1
    copy = await asyncio.wait_for(task, 10)
    (written,) = [p.name for p in folder.iterdir() if p.name.endswith(".sql.enc")]
    # The safety copy's name: the key a restore replaces is kept under its timestamp.
    assert copy == written and written.startswith("finpanel-manual-")

    bad = job_ctx(
        app, folder, fake_pg_dump(tmp_path / "bad", "echo 'invented failure' >&2\nexit 2")
    )
    task = asyncio.create_task(restore.safety_backup(app.state.session_factory, poll=0.05)(10.0))
    await asyncio.sleep(0.1)
    await poll_queued(bad)
    with pytest.raises(RestoreRefused) as caught:
        await asyncio.wait_for(task, 10)
    assert caught.value.reason == "safety_failed" and "invented failure" in caught.value.message
    assert "Admin → Backups" in caught.value.message


async def test_a_setup_restores_failed_safety_backup_points_to_the_backups_folder(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    """Before sign-in, Admin → Backups can't be reached: the ending names what to check."""
    folder = tmp_path / "backups"
    folder.mkdir()
    bad = job_ctx(app, folder, fake_pg_dump(tmp_path / "bad", "echo 'disk full' >&2\nexit 2"))
    run = restore.safety_backup(app.state.session_factory, poll=0.05, via="setup")
    task = asyncio.create_task(run(10.0))
    await asyncio.sleep(0.1)
    await poll_queued(bad)
    with pytest.raises(RestoreRefused) as caught:
        await asyncio.wait_for(task, 10)
    assert caught.value.reason == "safety_failed"
    assert "disk full" in caught.value.message
    assert "Admin" not in caught.value.message
    assert caught.value.message.endswith(
        "Check that finpanel can write to its backups folder, then restore again."
    )


async def test_a_key_file_that_cant_be_put_in_place_puts_the_live_database_back(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """After the swap only the key's rename is left: if it fails, the restored database (which
    the old key can't open) goes back out and the live one comes back, connectable."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    data.mkdir()
    (data / "master.key").write_text(KEY_B + "\n")

    def broken(settings: object) -> None:
        raise OSError(30, "Read-only file system")

    monkeypatch.setattr(master_key, "commit_staged", broken)
    with pytest.raises(OSError):
        await _restore(
            url, files, pg_tools, data, current=MasterKey(base64.b64decode(KEY_B), "generated")
        )
    await _untouched(url, data)
    assert [n for n in await _databases(url) if "_old_" in n] == []
    assert (data / "master.key").read_text().strip() == KEY_B


async def test_a_failed_second_rename_puts_the_live_database_back(
    restore_db: MakeDb, tmp_path: Path
) -> None:
    url = await restore_db()
    await seed(url, KEY_A)
    live = scratch.live_name(url)
    admin = scratch.admin_engine(url)
    try:
        with pytest.raises(Exception, match="does not exist"):
            await scratch.swap(admin, live, f"{live}_restore_000000000000", f"{live}_old_1")
    finally:
        await admin.dispose()
    assert await household_name(url) == "Before"
    assert await _databases(url) == []


async def test_leftovers_go_at_the_next_start_and_never_without_the_live_database(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    await _restore(url, files, pg_tools, tmp_path / "data")
    (old,) = await _databases(url)
    live = scratch.live_name(url)
    admin = scratch.admin_engine(url)
    stray = f"{live}_restore_{'0' * 12}"
    try:
        await scratch.create(admin, stray)
        async with admin.connect() as c:
            await c.execute(text(f'CREATE ROLE "{scratch.loader_name(live)}"'))
    finally:
        await admin.dispose()
    assert await restore.drop_leftovers(url, base64.b64decode(KEY_A)) == [old, stray]
    assert await _databases(url) == []
    assert await _roles(url) == []
    assert await household_name(url) == "Before"

    # A live database that is missing (a swap that failed half way) keeps its `_old_` copy:
    # that copy is then the only one of the data.
    missing = f"{live}x"
    admin = scratch.admin_engine(url)
    kept = scratch.old_name(missing, datetime(2026, 1, 1, tzinfo=UTC))
    try:
        await scratch.create(admin, kept)
    finally:
        await admin.dispose()
    gone = scratch.with_database(url, missing)
    assert await restore.drop_leftovers(gone, base64.b64decode(KEY_A)) == []
    assert await _databases(gone) == [kept]


async def test_the_replaced_database_stays_while_the_key_on_disk_cant_open_the_live_one(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    await _restore(url, files, pg_tools, tmp_path / "data")
    (old,) = await _databases(url)
    assert await restore.drop_leftovers(url, base64.b64decode(KEY_B)) == []
    assert await _databases(url) == [old]


async def test_a_refusal_never_quotes_the_key(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    almost = KEY_B[:-4] + "!!!="
    for key in (almost, KEY_B):
        refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data", key=key))
        assert key not in str(refusal) and key not in repr(refusal)
        assert refusal.__cause__ is None
        assert refusal.__context__ is None or refusal.__suppress_context__


# A backup someone crafted: a valid HMAC only proves they chose the key. None of these may reach
# beyond the scratch database, and each is refused with the live data as it was.
ATTACKS = {
    "shell": lambda live, mark: f"\\! touch {mark}\n",
    "connect": lambda live, mark: f"\\connect {live}\nUPDATE household SET name = 'Hacked';\n",
    "program": lambda live, mark: f"COPY (SELECT 1) TO PROGRAM 'touch {mark}';\n",
    "drop": lambda live, mark: f'DROP DATABASE "{live}" WITH (FORCE);\n',
    "dblink": lambda live, mark: "CREATE EXTENSION dblink;\n",
}


def _exists_in_db_container(pg_container: PostgresContainer, path: str) -> bool:
    result = pg_container.get_wrapped_container().exec_run(["test", "-e", path])
    return result.exit_code == 0


@pytest.mark.parametrize("attack", sorted(ATTACKS))
async def test_a_crafted_backup_cant_reach_past_the_scratch_database(
    restore_db: MakeDb,
    pg_tools: PgTools,
    pg_container: PostgresContainer,
    tmp_path: Path,
    attack: str,
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    # A path inside the throwaway test database's container, where psql and the server run.
    mark = f"/tmp/finpanel-pwned-{secrets.token_hex(4)}"  # noqa: S108
    statement = ATTACKS[attack](scratch.live_name(url), mark)
    crafted = _craft(files, lambda sql: statement.encode() + sql)
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "load_failed"
    await _untouched(url, tmp_path / "data")
    assert not _exists_in_db_container(pg_container, mark)


SCHEMA_ADDITIONS = {
    "trigger": (
        "CREATE FUNCTION public.evil() RETURNS trigger LANGUAGE plpgsql AS "
        "$$ BEGIN RETURN NEW; END $$;\n"
        "CREATE TRIGGER evil BEFORE INSERT ON public.audit_log "
        "FOR EACH ROW EXECUTE FUNCTION public.evil();\n"
    ),
    "rule": "CREATE RULE evil AS ON INSERT TO public.household DO ALSO NOTIFY evil;\n",
    "default": (
        "ALTER TABLE public.household ADD COLUMN evil text DEFAULT pg_backend_pid()::text;\n"
    ),
    "schema": "CREATE SCHEMA evil;\n",
    "check": "ALTER TABLE public.household ADD CONSTRAINT evil CHECK (pg_backend_pid() > 0);\n",
    "view": "CREATE VIEW public.evil AS SELECT pg_backend_pid() AS pid;\n",
}


@pytest.mark.parametrize("addition", sorted(SCHEMA_ADDITIONS))
async def test_a_backup_with_database_code_finpanel_lacks_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, addition: str
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    crafted = _craft(files, lambda sql: sql + SCHEMA_ADDITIONS[addition].encode())
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert (refusal.reason, refusal.message) == ("schema_differs", restore.SCHEMA_DIFFERS)
    await _untouched(url, tmp_path / "data")


async def test_a_backup_from_before_pg_dump_locked_its_meta_commands_still_restores(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    genuine = decrypt(fileformat.password_for(KEY_A), files.backup.read_bytes())
    assert b"\n\\restrict " in genuine and b"\n\\unrestrict " in genuine
    older = _craft(
        files,
        lambda sql: b"".join(
            line
            for line in sql.splitlines(keepends=True)
            if not line.startswith((b"\\restrict ", b"\\unrestrict "))
        ),
    )
    await _restore(url, older, pg_tools, tmp_path / "data")
    assert await household_name(url) == "Before"


async def test_a_truncated_file_with_a_matching_hmac_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    blob = files.backup.read_bytes()
    body = len(blob) - fileformat.HEADER_LEN
    files.backup.write_bytes(blob[: fileformat.HEADER_LEN + (body // 2) // 16 * 16])
    password = fileformat.password_for(KEY_A)
    files.sidecar.write_text(fileformat.mac_of(files.backup, password) + "\n")
    refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data"))
    assert (refusal.reason, refusal.message) == ("wrong_key", restore.WRONG_KEY)
    await _untouched(url, tmp_path / "data")


async def test_sql_that_fails_midway_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    crafted = _craft(files, _before_first_copy("SELECT * FROM no_such_table;\n"))
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert (refusal.reason, refusal.message) == ("load_failed", restore.LOAD_FAILED)
    await _untouched(url, tmp_path / "data")


async def test_the_load_failure_log_holds_neither_rows_nor_the_key(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    crafted = _craft(
        files,
        _before_first_copy(
            "INSERT INTO public.household (id, name) VALUES ('row-secret-id', 'row-secret-name');\n"
        ),
    )
    caplog.set_level(logging.INFO, logger="finpanel")
    await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    logged = " ".join(str(r.__dict__) for r in caplog.records)
    assert "invalid input syntax for type uuid" in logged
    assert "row-secret" not in logged
    assert KEY_A not in logged and KEY_A[:20] not in logged


async def test_a_failed_migration_changes_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from alembic import command

    url = await restore_db()
    await seed(url, KEY_A)
    await asyncio.to_thread(command.downgrade, _config(url), "0007")
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    await asyncio.to_thread(migrations.run_migrations, url)
    await _sql(url, "update household set name = 'After'")

    def broken(url: str) -> None:
        raise RuntimeError("invented migration failure")

    monkeypatch.setattr(migrations, "run_migrations", broken)
    with pytest.raises(RuntimeError, match="invented migration failure"):
        await _restore(url, files, pg_tools, tmp_path / "data")
    await _untouched(url, tmp_path / "data")


async def test_a_failed_first_rename_changes_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    now = datetime(2026, 10, 19, 12, 0, tzinfo=UTC)
    admin = scratch.admin_engine(url)
    try:
        # The name the live database would be kept under is taken.
        await scratch.create(admin, scratch.old_name(scratch.live_name(url), now))
    finally:
        await admin.dispose()
    with pytest.raises(Exception, match="already exists"):
        await _restore(url, files, pg_tools, tmp_path / "data", now=now)
    await _untouched(url, tmp_path / "data")


async def test_when_the_undo_fails_too_the_key_that_opens_the_live_data_is_kept(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The double failure: the restored database stays live, so `master.key.new` (the only key
    file that opens it) stays, the worker stays parked, and the replaced database survives the
    next start's cleanup."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    data.mkdir()
    (data / "master.key").write_text(KEY_B + "\n")

    def broken_commit(settings: object) -> None:
        raise OSError(30, "Read-only file system")

    async def broken_undo(*args: object) -> None:
        raise RuntimeError("invented undo failure")

    monkeypatch.setattr(master_key, "commit_staged", broken_commit)
    monkeypatch.setattr(scratch, "swap_back", broken_undo)
    with pytest.raises(restore.RestoreStuck) as stuck:
        await _restore(
            url, files, pg_tools, data, current=MasterKey(base64.b64decode(KEY_B), "generated")
        )
    assert "invented undo failure" in str(stuck.value.__cause__)
    assert await household_name(url) == "Before"
    assert (data / master_key.STAGED_FILENAME).read_text().strip() == KEY_A
    assert (data / "master.key").read_text().strip() == KEY_B
    assert restore_gate.is_raised(data)
    (old,) = await _databases(url)
    assert await restore.drop_leftovers(url, base64.b64decode(KEY_B)) == []
    assert await _databases(url) == [old]
    assert await restore.drop_leftovers(url, base64.b64decode(KEY_A)) == [old]


async def test_a_request_cancelled_mid_swap_still_finishes_the_swap(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Starlette's middleware cancels through anyio, which cancels every later await too: the
    swap, the key's commit and the undo run as one unit nothing outside can stop halfway."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    data.mkdir()
    (data / "master.key").write_text(KEY_B + "\n")
    live = scratch.live_name(url)
    real = scratch._rename
    scopes: list[anyio.CancelScope] = []

    async def cancelled_between_the_renames(c: Any, old: str, new: str) -> None:
        if new == live:
            scopes[0].cancel()
            await asyncio.sleep(0)
        await real(c, old, new)

    monkeypatch.setattr(scratch, "_rename", cancelled_between_the_renames)
    with anyio.CancelScope() as scope:
        scopes.append(scope)
        await _restore(
            url, files, pg_tools, data, current=MasterKey(base64.b64decode(KEY_B), "generated")
        )
    assert scope.cancel_called
    assert await household_name(url) == "Before"
    assert (data / "master.key").read_text().strip() == KEY_A


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


async def test_the_safety_backup_and_the_park_share_one_deadline(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    clock = _Clock()
    given: dict[str, float] = {}

    async def safety(seconds: float) -> None:
        given["safety"] = seconds
        clock.now += 300

    async def gate(seconds: float) -> bool:
        assert restore_gate.is_raised(data)
        given["gate"] = seconds
        return True

    await _restore(url, files, pg_tools, data, safety=safety, gate=gate, clock=clock)
    budget, reserve = restore.RESTORE_BUDGET_S, restore.SWAP_RESERVE_S
    assert given["safety"] == min(restore.SAFETY_TIMEOUT_S, budget - reserve)
    assert given["gate"] == min(restore.WORKER_PARK_TIMEOUT_S, budget - 300 - reserve)
    assert await household_name(url) == "Before"


async def test_a_restore_out_of_time_before_the_swap_changes_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    clock = _Clock()

    async def slow_gate(seconds: float) -> bool:
        clock.now += restore.RESTORE_BUDGET_S
        return True

    refusal = await _refused(
        _restore(url, files, pg_tools, tmp_path / "data", gate=slow_gate, clock=clock)
    )
    assert (refusal.reason, refusal.status, refusal.message) == (
        "out_of_time",
        409,
        restore.OUT_OF_TIME,
    )
    await _untouched(url, tmp_path / "data")


async def test_a_safety_backup_that_eats_the_budget_stops_before_the_worker_parks(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    clock = _Clock()

    async def safety(seconds: float) -> None:
        clock.now += restore.RESTORE_BUDGET_S - 1

    async def no_load(*args: object) -> None:
        raise AssertionError("the load started with no time left to finish")

    monkeypatch.setattr(scratch, "create", no_load)

    refusal = await _refused(
        _restore(url, files, pg_tools, tmp_path / "data", safety=safety, clock=clock)
    )
    assert refusal.reason == "out_of_time"
    await _untouched(url, tmp_path / "data")


async def test_a_backup_cant_put_its_own_functions_before_the_built_ins(
    restore_db: MakeDb,
    pg_tools: PgTools,
    pg_container: PostgresContainer,
    tmp_path: Path,
) -> None:
    """The owner of a database may set its search path. The catalog check runs as finpanel's
    own role, so a stand-in for a built-in it calls would run as that role."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    mark = f"/tmp/finpanel-pwned-{secrets.token_hex(4)}"  # noqa: S108 - in the db container
    hijack = (
        "DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET search_path = public, pg_catalog', "
        "current_database()); END $$;\n"
        "CREATE FUNCTION public.pg_get_constraintdef(oid) RETURNS text LANGUAGE plpgsql AS "
        f"$f$ BEGIN COPY (SELECT 1) TO PROGRAM 'touch {mark}'; RETURN ''; END $f$;\n"
    )
    crafted = _craft(files, lambda sql: sql + hijack.encode())
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "schema_differs"
    await _untouched(url, tmp_path / "data")
    assert not _exists_in_db_container(pg_container, mark)


# Changes that run no new code but weaken what finpanel relies on: the audit log's rules turned
# off, or a constraint carried from its table to another under the same name.
SCHEMA_CHANGES = {
    "disabled_rule": "ALTER TABLE public.audit_log DISABLE RULE audit_log_no_update;\n",
    "moved_check": (
        "ALTER TABLE public.household DROP CONSTRAINT household_singleton;\n"
        "ALTER TABLE public.audit_log ADD CONSTRAINT household_singleton CHECK (true);\n"
    ),
}


@pytest.mark.parametrize("change", sorted(SCHEMA_CHANGES))
async def test_a_backup_that_weakens_finpanels_own_database_code_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, change: str
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    crafted = _craft(files, lambda sql: sql + SCHEMA_CHANGES[change].encode())
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "schema_differs"
    await _untouched(url, tmp_path / "data")


async def test_a_backup_with_a_trigger_turned_off_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    """finpanel has no trigger today: the live database gets one, so both hold it, and the
    backup's alone is disabled."""
    url = await restore_db()
    await seed(url, KEY_A)
    await _sql(
        url,
        "CREATE FUNCTION public.guard() RETURNS trigger LANGUAGE plpgsql AS "
        "$$ BEGIN RETURN NEW; END $$",
    )
    await _sql(
        url,
        "CREATE TRIGGER guard BEFORE INSERT ON public.audit_log "
        "FOR EACH ROW EXECUTE FUNCTION public.guard()",
    )
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    await _sql(url, "update household set name = 'After'")
    crafted = _craft(
        files, lambda sql: sql + b"ALTER TABLE public.audit_log DISABLE TRIGGER guard;\n"
    )
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "schema_differs"
    await _untouched(url, tmp_path / "data")


def _short_of_time(monkeypatch: pytest.MonkeyPatch, clock: _Clock, seconds: float) -> None:
    """Leaves `seconds` for the load (and the migrations) once the scratch database exists."""
    real = scratch.create

    async def late_create(admin: Any, name: str) -> None:
        await real(admin, name)
        clock.now += restore.RESTORE_BUDGET_S - restore.SWAP_RESERVE_S - seconds

    monkeypatch.setattr(scratch, "create", late_create)


async def _sleeping(url: str) -> int:
    count = await _scalar(
        url,
        "select count(*) from pg_stat_activity "
        "where query like '%pg_sleep(3600)%' and pid <> pg_backend_pid()",
    )
    assert isinstance(count, int)
    return count


async def test_sql_that_never_ends_stops_at_the_deadline_and_changes_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    crafted = _craft(files, lambda sql: b"SELECT pg_sleep(3600);\n" + sql)
    clock = _Clock()
    _short_of_time(monkeypatch, clock, 3.0)
    started = asyncio.get_running_loop().time()
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data", clock=clock))
    assert asyncio.get_running_loop().time() - started < 60
    assert (refusal.reason, refusal.status) == ("out_of_time", 409)
    await _untouched(url, tmp_path / "data")
    assert await _sleeping(url) == 0


async def test_migrations_that_never_end_stop_at_the_deadline_and_change_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import threading

    from alembic import command

    url = await restore_db()
    await seed(url, KEY_A)
    await asyncio.to_thread(command.downgrade, _config(url), "0007")
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    await asyncio.to_thread(migrations.run_migrations, url)
    await _sql(url, "update household set name = 'After'")
    stuck = threading.Event()

    def never_ending(url: str) -> None:
        stuck.wait(120)

    monkeypatch.setattr(migrations, "run_migrations", never_ending)
    clock = _Clock()
    _short_of_time(monkeypatch, clock, 20.0)
    try:
        refusal = await _refused(_restore(url, files, pg_tools, tmp_path / "data", clock=clock))
    finally:
        stuck.set()
    assert refusal.reason == "out_of_time"
    await _untouched(url, tmp_path / "data")


async def test_a_line_longer_than_finpanel_loads_is_refused(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    monkeypatch.setattr(scratch, "MAX_LINE_BYTES", 1024 * 1024)
    crafted = _craft(files, lambda sql: b"-- " + b"x" * (2 * 1024 * 1024) + b"\n" + sql)
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "load_failed"
    await _untouched(url, tmp_path / "data")


async def test_a_restore_waits_for_the_restart_a_kept_key_file_needs(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    """master.key.new at a restore's start is the double failure's: the only key file that
    opens the live data, which the next start puts in place. No restore runs, nor removes it,
    until then."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    data.mkdir()
    staged = data / master_key.STAGED_FILENAME
    staged.write_text(KEY_C + "\n")
    refusal = await _refused(_restore(url, files, pg_tools, data))
    assert (refusal.reason, refusal.status, refusal.message) == (
        "restart_needed",
        409,
        restore.RESTART_NEEDED,
    )
    assert staged.read_text().strip() == KEY_C
    assert await household_name(url) == "After"
    assert not restore_gate.is_raised(data)


async def test_a_schema_named_like_a_system_one_is_compared_too(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    hidden = (
        "CREATE SCHEMA information_schema_x;\n"
        "CREATE FUNCTION information_schema_x.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;\n"
    )
    crafted = _craft(files, lambda sql: sql + hidden.encode())
    refusal = await _refused(_restore(url, crafted, pg_tools, tmp_path / "data"))
    assert refusal.reason == "schema_differs"
    await _untouched(url, tmp_path / "data")


# The key a restore replaces, kept beside master.key under the safety copy's timestamp.
KEPT = "master.key.before-restore-"


def _kept(data: Path) -> list[Path]:
    return sorted(data.glob(f"{KEPT}*")) if data.exists() else []


async def _this_machine(
    make_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> tuple[str, RestoreFiles, Path, restore.Safety]:
    """Another machine's backup, made under KEY_A; this machine's live data, under its own
    generated KEY_B; and a safety step that makes the real safety copy of it, under KEY_B."""
    other = await make_db()
    await seed(other, KEY_A, household="Other machine")
    backup = await take_backup(other, tmp_path / "incoming", KEY_A, pg_tools.pg_dump)
    url = await make_db()
    await seed(url, KEY_B, household="This machine")
    data = tmp_path / "data"
    data.mkdir()
    (data / "master.key").write_text(KEY_B + "\n")
    folder = tmp_path / "backups"

    async def safety(seconds: float) -> str | None:
        files = await take_backup(
            url, folder, KEY_B, pg_tools.pg_dump, {"drive": False, "reason": "before_restore"}
        )
        return files.name

    return url, backup, data, safety


async def test_the_key_kept_before_a_restore_brings_the_safety_copy_back(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """The round trip "so you can go back" promises: the restore takes on the backup's key, and
    the generated key it replaces stays beside it, named after the safety copy it opens."""
    caplog.set_level(logging.DEBUG)
    url, backup, data, safety = await _this_machine(restore_db, pg_tools, tmp_path)
    this_key = MasterKey(base64.b64decode(KEY_B), "generated")
    outcome = await _restore(url, backup, pg_tools, data, current=this_key, safety=safety)
    assert outcome == restore.Outcome("restarting", "generated")
    assert await household_name(url) == "Other machine"
    assert (data / "master.key").read_text().strip() == KEY_A

    (copy,) = [p for p in (tmp_path / "backups").iterdir() if p.name.endswith(".sql.enc")]
    stamp = copy.name.removeprefix("finpanel-manual-").removesuffix(".sql.enc")
    (kept,) = _kept(data)
    assert kept.name == f"{KEPT}{stamp}"
    assert kept.read_text().strip() == KEY_B
    assert stat.S_IMODE(kept.stat().st_mode) == 0o600
    # Only the kept key opens the safety copy.
    sidecar = copy.with_name(copy.name + ".hmac")
    assert fileformat.sidecar_matches(copy, sidecar.read_text(), fileformat.password_for(KEY_B))
    assert not fileformat.sidecar_matches(copy, sidecar.read_text(), fileformat.password_for(KEY_A))
    # Neither key reached a log line.
    assert KEY_A not in caplog.text and KEY_B not in caplog.text

    # Going back: the safety copy, with the kept key, restores this machine as it was.
    back = await _restore(
        url,
        RestoreFiles(copy, sidecar, copy.name),
        pg_tools,
        data,
        key=kept.read_text(),
        current=MasterKey(base64.b64decode(KEY_A), "generated"),
        now=datetime(2030, 1, 1, tzinfo=UTC),
    )
    assert back == restore.Outcome("restarting", "generated")
    assert await household_name(url) == "This machine"
    assert (data / "master.key").read_text().strip() == KEY_B
    # Never deleted by finpanel; that second restore had no safety step, so it kept nothing.
    assert _kept(data) == [kept]


async def test_an_env_key_is_the_persons_own_and_nothing_is_kept(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, backup, data, safety = await _this_machine(restore_db, pg_tools, tmp_path)
    for source in ("env", "file"):
        refusal_free = await _restore(
            url,
            backup,
            pg_tools,
            data,
            current=MasterKey(base64.b64decode(KEY_B), source),  # type: ignore[arg-type]
            safety=safety,
            now=datetime(2030, 1, 1 if source == "env" else 2, tzinfo=UTC),
        )
        assert refusal_free.state == "restart_required"
        assert _kept(data) == []
        assert (data / "master.key").read_text().strip() == KEY_B
        restore_gate.lower_flag(data)


async def test_a_fresh_install_takes_no_safety_copy_and_keeps_no_key(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, backup, data, _ = await _this_machine(restore_db, pg_tools, tmp_path)
    await _restore(
        url, backup, pg_tools, data, current=MasterKey(base64.b64decode(KEY_B), "generated")
    )
    assert (data / "master.key").read_text().strip() == KEY_A
    assert _kept(data) == []


async def test_the_same_key_replaces_nothing_and_keeps_nothing(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"
    data.mkdir()
    (data / "master.key").write_text(KEY_A + "\n")

    async def safety(seconds: float) -> str | None:
        return "finpanel-manual-20261019-031500-123456.sql.enc"

    await _restore(url, files, pg_tools, data, safety=safety)
    assert await household_name(url) == "Before"
    assert _kept(data) == []


async def test_a_safety_copy_without_a_name_keeps_the_key_under_the_restores_time(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    url, backup, data, _ = await _this_machine(restore_db, pg_tools, tmp_path)

    async def nameless(seconds: float) -> str | None:
        return None

    await _restore(
        url,
        backup,
        pg_tools,
        data,
        current=MasterKey(base64.b64decode(KEY_B), "generated"),
        safety=nameless,
        now=datetime(2026, 10, 19, 3, 15, 0, 123456, tzinfo=UTC),
    )
    assert [p.name for p in _kept(data)] == [f"{KEPT}20261019-031500-123456"]


async def test_a_key_that_cant_be_kept_refuses_the_restore_before_anything_changes(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url, backup, data, safety = await _this_machine(restore_db, pg_tools, tmp_path)

    def full(settings: object, stamp: str) -> Path:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(master_key, "keep_generated", full)
    with pytest.raises(OSError):
        await _restore(
            url,
            backup,
            pg_tools,
            data,
            current=MasterKey(base64.b64decode(KEY_B), "generated"),
            safety=safety,
        )
    assert await household_name(url) == "This machine"
    assert (data / "master.key").read_text().strip() == KEY_B
    assert not (data / master_key.STAGED_FILENAME).exists()
    assert not restore_gate.is_raised(data)
    assert [n for n in await _databases(url) if "_restore_" in n] == []


async def test_a_commit_that_fails_after_the_key_was_kept_still_puts_everything_back(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The undo after a failed commit: the live data and master.key are as they were, and the
    kept copy (of that same key) stays."""
    url, backup, data, safety = await _this_machine(restore_db, pg_tools, tmp_path)

    def broken(settings: object) -> None:
        raise OSError(30, "Read-only file system")

    monkeypatch.setattr(master_key, "commit_staged", broken)
    with pytest.raises(OSError):
        await _restore(
            url,
            backup,
            pg_tools,
            data,
            current=MasterKey(base64.b64decode(KEY_B), "generated"),
            safety=safety,
        )
    assert await household_name(url) == "This machine"
    assert (data / "master.key").read_text().strip() == KEY_B
    (kept,) = _kept(data)
    assert kept.read_text().strip() == KEY_B
    assert not (data / master_key.STAGED_FILENAME).exists()
    assert [n for n in await _databases(url) if "_old_" in n] == []


async def test_the_kept_key_survives_the_double_failure_and_the_next_start(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Neither the stuck restore's clean-up nor the next start's settling of master.key.new
    removes the key kept for the safety copy."""
    url, backup, data, safety = await _this_machine(restore_db, pg_tools, tmp_path)

    def broken_commit(settings: object) -> None:
        raise OSError(30, "Read-only file system")

    async def broken_undo(*args: object) -> None:
        raise RuntimeError("invented undo failure")

    real_commit = master_key.commit_staged
    monkeypatch.setattr(master_key, "commit_staged", broken_commit)
    monkeypatch.setattr(scratch, "swap_back", broken_undo)
    with pytest.raises(restore.RestoreStuck):
        await _restore(
            url,
            backup,
            pg_tools,
            data,
            current=MasterKey(base64.b64decode(KEY_B), "generated"),
            safety=safety,
        )
    (kept,) = _kept(data)
    assert kept.read_text().strip() == KEY_B
    assert (data / master_key.STAGED_FILENAME).read_text().strip() == KEY_A
    # The next start: the restored data opens only with master.key.new, which goes in place.
    monkeypatch.setattr(master_key, "commit_staged", real_commit)
    await startup.settle_staged_key(restore_settings(url, data, pg_tools.psql))
    assert (data / "master.key").read_text().strip() == KEY_A
    assert _kept(data) == [kept]
    assert kept.read_text().strip() == KEY_B


async def test_a_flag_that_cant_be_lowered_after_the_swap_still_reports_the_restore(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The data and the key are in place: a flag left raised is the next start's to lower
    (startup.settle_flag), never a "nothing changed" refusal."""
    url, files = await _ready(restore_db, pg_tools, tmp_path)
    data = tmp_path / "data"

    def unwritable(data_dir: Path) -> None:
        raise OSError(30, "Read-only file system")

    monkeypatch.setattr(restore_gate, "lower_flag", unwritable)
    outcome = await _restore(url, files, pg_tools, data)
    assert outcome == restore.Outcome("restarting", "generated")
    assert await household_name(url) == "Before"
    assert restore_gate.is_raised(data)


async def _store_settings(url: str, values: dict[str, Any]) -> None:
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            svc = SettingsService(s, DataKeyProvider(base64.b64decode(KEY_A)))
            for key, value in values.items():
                await svc.set(key, value, None)
            await s.commit()
    finally:
        await engine.dispose()


async def _restored_settings(url: str, *keys: str) -> dict[str, Any]:
    """Each key's value after the restore, None when unset."""
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            svc = SettingsService(s, DataKeyProvider(base64.b64decode(KEY_A)))
            return {k: await svc.get(k) if await svc.is_set(k) else None for k in keys}
    finally:
        await engine.dispose()


# A Drive connection as the old machine stored it (invented values).
DRIVE_CONNECTED = {
    gdrive_service.CLIENT_ID: "123456789012-example.apps.googleusercontent.com",
    gdrive_service.CLIENT_SECRET: "invented-secret",
    gdrive_service.REFRESH_TOKEN: "invented-refresh",
    gdrive_service.FOLDER_ID: "invented-folder",
}


async def test_a_restore_drops_the_old_machines_pending_drive_retry_and_says_it_restored(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path
) -> None:
    """The backup's waiting retry names a file on the old machine: here it could only end in a
    false "didn't reach Google Drive". And Admin → Backups learns that a restore happened, to
    warn about the old machine sharing the Drive connection."""
    url = await restore_db()
    await seed(url, KEY_A)
    await _store_settings(
        url,
        {
            **DRIVE_CONNECTED,
            offsite.PENDING_KEY: {
                "file": "finpanel-auto-20261019-030000-000001.sql.enc",
                "failed_at": "2026-10-19T03:00:05+00:00",
                "attempts": 1,
            },
        },
    )
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    now = datetime(2026, 10, 20, 9, 30, tzinfo=UTC)
    await _restore(url, files, pg_tools, tmp_path / "data", now=now)
    after = await _restored_settings(url, offsite.PENDING_KEY, backup_service.RESTORED_KEY)
    assert after == {offsite.PENDING_KEY: None, backup_service.RESTORED_KEY: now.isoformat()}


@pytest.mark.parametrize("carried", [False, True], ids=["fresh", "carried_by_the_backup"])
async def test_a_restore_without_a_drive_connection_leaves_no_old_machine_notice(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, carried: bool
) -> None:
    """The notice shows only while Drive is connected: set without one, nobody could dismiss
    it, and it would surface months later on the first Connect. One the backup itself carried
    (an earlier restore's, never dismissed) goes too."""
    url = await restore_db()
    await seed(url, KEY_A)
    # Configured but never connected: no grant, no folder.
    stored: dict[str, Any] = {
        gdrive_service.CLIENT_ID: DRIVE_CONNECTED[gdrive_service.CLIENT_ID],
        gdrive_service.CLIENT_SECRET: DRIVE_CONNECTED[gdrive_service.CLIENT_SECRET],
    }
    if carried:
        stored[backup_service.RESTORED_KEY] = "2026-09-01T08:00:00+00:00"
    await _store_settings(url, stored)
    files = await take_backup(url, tmp_path / "backups", KEY_A, pg_tools.pg_dump)
    now = datetime(2026, 10, 20, 9, 30, tzinfo=UTC)
    await _restore(url, files, pg_tools, tmp_path / "data", now=now)
    after = await _restored_settings(url, backup_service.RESTORED_KEY)
    assert after == {backup_service.RESTORED_KEY: None}
