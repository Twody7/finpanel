from __future__ import annotations

import asyncio
import base64
import stat
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text

from finpanel.core import master_key, restore_gate
from finpanel.core.audit import AuditLog
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.master_key import MasterKey
from finpanel.core.migrations import _config, head_revision
from finpanel.modules.auth.models import Session
from finpanel.modules.backup import restore, scratch
from finpanel.modules.backup.restore import RestoreFiles, RestoreRefused
from finpanel.modules.household.models import Household
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.worker.runner import poll_queued
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import (
    PgTools,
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
    )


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
    assert master_key.resolve(settings, create=False).encoded == KEY_A
    assert stat.S_IMODE((data / "master.key").stat().st_mode) == 0o600
    assert not (data / master_key.STAGED_FILENAME).exists()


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

    async def slow_gate() -> bool:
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

    async def busy() -> bool:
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
    async def failing() -> None:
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
    task = asyncio.create_task(run())
    await asyncio.sleep(0.1)
    assert await poll_queued(good) == 1
    await asyncio.wait_for(task, 10)
    assert len([p for p in folder.iterdir() if p.name.endswith(".sql.enc")]) == 1

    bad = job_ctx(
        app, folder, fake_pg_dump(tmp_path / "bad", "echo 'invented failure' >&2\nexit 2")
    )
    task = asyncio.create_task(restore.safety_backup(app.state.session_factory, poll=0.05)())
    await asyncio.sleep(0.1)
    await poll_queued(bad)
    with pytest.raises(RestoreRefused) as caught:
        await asyncio.wait_for(task, 10)
    assert caught.value.reason == "safety_failed" and "invented failure" in caught.value.message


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
    assert await restore.drop_leftovers(url) == [old]
    assert await _databases(url) == []
    assert await household_name(url) == "Before"

    # A live database that is missing (a swap that failed half way) keeps its `_old_` copy:
    # that copy is then the only one of the data.
    missing = f"{scratch.live_name(url)}x"
    admin = scratch.admin_engine(url)
    kept = scratch.old_name(missing, datetime(2026, 1, 1, tzinfo=UTC))
    try:
        await scratch.create(admin, kept)
    finally:
        await admin.dispose()
    gone = scratch.with_database(url, missing)
    assert await restore.drop_leftovers(gone) == []
    assert await _databases(gone) == [kept]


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
