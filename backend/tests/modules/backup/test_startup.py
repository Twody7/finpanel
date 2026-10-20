"""What the api puts right at a start, before it serves, after a restore that was cut short:
`modules/backup/startup.py`, run by the lifespan (and, for the live database, by the entrypoint
before the migrations)."""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import subprocess
import sys
from collections.abc import Awaitable, Callable
from pathlib import Path

import pytest
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import text

from finpanel.core import master_key, restore_gate
from finpanel.core.config import Settings, get_settings, reset_settings_cache
from finpanel.main import create_app
from finpanel.modules.backup import scratch
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import household_name, seed

MakeDb = Callable[[], Awaitable[str]]
KEY_A = MASTER_KEY
KEY_B = base64.b64encode(b"\x02" * 32).decode()
KEY_C = base64.b64encode(b"\x03" * 32).decode()
KEPT = "master.key.before-restore-"
ENTRYPOINT = Path(__file__).resolve().parents[3] / "entrypoint.sh"


async def _admin_sql(url: str, statement: str) -> None:
    admin = scratch.admin_engine(url)
    try:
        async with admin.connect() as c:
            await c.execute(text(statement))
    finally:
        await admin.dispose()


async def _allows_connections(url: str) -> bool:
    admin = scratch.admin_engine(url)
    try:
        async with admin.connect() as c:
            return bool(
                (
                    await c.execute(
                        text("select datallowconn from pg_database where datname = :n"),
                        {"n": scratch.live_name(url)},
                    )
                ).scalar_one()
            )
    finally:
        await admin.dispose()


async def _leftovers(url: str) -> list[str]:
    admin = scratch.admin_engine(url)
    try:
        return await scratch.leftovers(admin, scratch.live_name(url))
    finally:
        await admin.dispose()


async def _cut_mid_swap(url: str) -> str:
    """What a restore killed between its two renames leaves: no live database, the replaced
    one under its `_old_` name and closed to connections."""
    live = scratch.live_name(url)
    old = f"{live}_old_20260101000000"
    await _admin_sql(url, f'ALTER DATABASE "{live}" ALLOW_CONNECTIONS false')
    await _admin_sql(url, f'ALTER DATABASE "{live}" RENAME TO "{old}"')
    return old


async def _start(
    url: str, data: Path, monkeypatch: pytest.MonkeyPatch, *, env_key: bool
) -> FastAPI:
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(data))
    if not env_key:
        monkeypatch.delenv("FINPANEL_MASTER_KEY")
    reset_settings_cache()
    app = create_app()
    async with app.router.lifespan_context(app):
        return app


async def test_a_start_puts_back_the_live_database_a_cut_swap_left_under_its_old_name(
    restore_db: MakeDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await restore_db()
    await seed(url, KEY_A, household="Kept")
    await _cut_mid_swap(url)
    await _start(url, tmp_path / "data", monkeypatch, env_key=True)
    assert await household_name(url) == "Kept"
    assert await _allows_connections(url)
    assert await _leftovers(url) == []


async def test_with_two_old_databases_a_start_renames_neither(
    restore_db: MakeDb, caplog: pytest.LogCaptureFixture
) -> None:
    from finpanel.modules.backup import startup

    url = await restore_db()
    old = await _cut_mid_swap(url)
    other = old.replace("20260101000000", "20260102000000")
    await _admin_sql(url, f'CREATE DATABASE "{other}"')
    caplog.set_level(logging.ERROR, logger="finpanel")
    await startup.recover_live(url)
    assert sorted(await _leftovers(url)) == sorted([old, other])
    assert any(r.levelno == logging.CRITICAL for r in caplog.records)


async def test_a_start_lets_the_live_database_take_connections_again(
    restore_db: MakeDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An undo that renamed both databases back but couldn't reopen the live one."""
    url = await restore_db()
    await seed(url, KEY_A, household="Kept")
    await _admin_sql(url, f'ALTER DATABASE "{scratch.live_name(url)}" ALLOW_CONNECTIONS false')
    await _start(url, tmp_path / "data", monkeypatch, env_key=True)
    assert await _allows_connections(url)
    assert await household_name(url) == "Kept"


def test_the_entrypoint_puts_the_live_database_back_before_the_migrations() -> None:
    script = ENTRYPOINT.read_text()
    api = script.split("api)", 1)[1].split(";;", 1)[0]
    assert "finpanel.modules.backup.startup" in api
    assert api.index("finpanel.modules.backup.startup") < api.index("run_migrations")


async def test_the_entrypoints_step_runs_on_its_own(restore_db: MakeDb) -> None:
    url = await restore_db()
    await seed(url, KEY_A, household="Kept")
    await _cut_mid_swap(url)
    env = {**os.environ, "DATABASE_URL": url}
    done = await asyncio.to_thread(
        subprocess.run,
        [sys.executable, "-m", "finpanel.modules.backup.startup"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert await household_name(url) == "Kept"
    assert await _allows_connections(url)


async def test_a_staged_key_that_opens_the_live_data_goes_in_place_before_leftovers_go(
    restore_db: MakeDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Killed after the swap, before the key's commit: the live data is the backup's, which
    only master.key.new opens. The start commits it, then drops the replaced database with the
    key it now has."""
    url = await restore_db()
    await seed(url, KEY_A)
    data = tmp_path / "data"
    data.mkdir()
    (data / master_key.GENERATED_FILENAME).write_text(KEY_B + "\n")
    (data / master_key.STAGED_FILENAME).write_text(KEY_A + "\n")
    kept = data / f"{KEPT}20260101-000000-000000"
    kept.write_text(KEY_C + "\n")
    await _admin_sql(url, f'CREATE DATABASE "{scratch.live_name(url)}_old_20260101000000"')
    restore_gate.raise_flag(data)
    app = await _start(url, data, monkeypatch, env_key=False)
    assert (data / master_key.GENERATED_FILENAME).read_text().strip() == KEY_A
    # A key kept before a restore is never committed, discarded or used.
    assert kept.read_text().strip() == KEY_C
    assert not (data / master_key.STAGED_FILENAME).exists()
    assert app.state.master_key.key == base64.b64decode(KEY_A)
    assert not restore_gate.is_raised(data)
    assert await _leftovers(url) == []


async def test_a_staged_key_goes_when_the_current_one_opens_the_live_data(
    restore_db: MakeDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await restore_db()
    await seed(url, KEY_A)
    data = tmp_path / "data"
    data.mkdir()
    (data / master_key.GENERATED_FILENAME).write_text(KEY_A + "\n")
    (data / master_key.STAGED_FILENAME).write_text(KEY_B + "\n")
    kept = data / f"{KEPT}20260101-000000-000000"
    kept.write_text(KEY_B + "\n")
    await _start(url, data, monkeypatch, env_key=False)
    assert (data / master_key.GENERATED_FILENAME).read_text().strip() == KEY_A
    assert not (data / master_key.STAGED_FILENAME).exists()
    assert kept.read_text().strip() == KEY_B


async def test_a_file_the_start_cant_remove_is_a_warning_not_a_silence(
    restore_db: MakeDb,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    url = await restore_db()
    restore_gate.raise_flag(tmp_path / "data")

    def stuck(data_dir: Path) -> None:
        raise PermissionError("invented: read-only volume")

    monkeypatch.setattr(restore_gate, "lower_flag", stuck)
    # The lifespan's own logging set-up would take caplog's handler off the root logger.
    monkeypatch.setattr("finpanel.main.configure_logging", lambda level: None)
    caplog.set_level(logging.WARNING, logger="finpanel")
    await _start(url, tmp_path / "data", monkeypatch, env_key=True)
    assert any("restore-in-progress" in r.getMessage() for r in caplog.records)


async def test_a_start_keeps_the_worker_parked_while_its_key_cant_open_the_live_data(
    restore_db: MakeDb,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """restart_required, then a start before the person set the key: the worker must not run
    scheduled backups on a key that opens nothing."""
    url = await restore_db()
    await seed(url, KEY_A)
    data = tmp_path / "data"
    restore_gate.raise_flag(data)
    monkeypatch.setenv("FINPANEL_MASTER_KEY", KEY_B)
    monkeypatch.setattr("finpanel.main.configure_logging", lambda level: None)
    caplog.set_level(logging.WARNING, logger="finpanel")
    await _start(url, data, monkeypatch, env_key=True)
    assert restore_gate.is_raised(data)
    assert any("parked" in r.getMessage() for r in caplog.records)
    monkeypatch.setenv("FINPANEL_MASTER_KEY", KEY_A)
    await _start(url, data, monkeypatch, env_key=True)
    assert not restore_gate.is_raised(data)


def _generated(url: str, data: Path) -> Settings:
    return get_settings().model_copy(
        update={
            "database_url": SecretStr(url),
            "data_dir": data,
            "master_key": None,
            "master_key_file": None,
        }
    )


def _keys(data: Path, current: str, staged: str) -> None:
    data.mkdir(parents=True, exist_ok=True)
    (data / master_key.GENERATED_FILENAME).write_text(current + "\n")
    (data / master_key.STAGED_FILENAME).write_text(staged + "\n")


async def test_both_key_files_stay_while_the_live_database_cant_be_read(tmp_path: Path) -> None:
    from finpanel.modules.backup import startup

    data = tmp_path / "data"
    _keys(data, KEY_B, KEY_A)
    nowhere = "postgresql+asyncpg://nobody:nothing@127.0.0.1:1/nothing"
    await startup.settle_staged_key(_generated(nowhere, data))
    assert (data / master_key.GENERATED_FILENAME).read_text().strip() == KEY_B
    assert (data / master_key.STAGED_FILENAME).read_text().strip() == KEY_A


async def test_a_staged_key_that_cant_be_put_in_place_stays_for_the_next_start(
    restore_db: MakeDb,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    from finpanel.modules.backup import startup

    url = await restore_db()
    await seed(url, KEY_A)
    data = tmp_path / "data"
    _keys(data, KEY_B, KEY_A)

    def stuck(settings: object) -> None:
        raise PermissionError("invented: read-only volume")

    monkeypatch.setattr(master_key, "commit_staged", stuck)
    caplog.set_level(logging.ERROR, logger="finpanel")
    await startup.settle_staged_key(_generated(url, data))
    assert (data / master_key.STAGED_FILENAME).read_text().strip() == KEY_A
    assert (data / master_key.GENERATED_FILENAME).read_text().strip() == KEY_B
    assert any(r.levelno == logging.ERROR for r in caplog.records)


async def test_with_the_server_down_the_live_check_neither_raises_nor_fails_the_start() -> None:
    from finpanel.modules.backup import startup

    nowhere = "postgresql+asyncpg://nobody:nothing@127.0.0.1:1/nothing"
    await startup.recover_live(nowhere)
    env = {**os.environ, "DATABASE_URL": nowhere}
    done = await asyncio.to_thread(
        subprocess.run,
        [sys.executable, "-m", "finpanel.modules.backup.startup"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert done.returncode == 0, done.stderr


async def test_a_start_that_cant_read_the_database_keeps_the_worker_parked_and_says_so(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    from finpanel.modules.backup import startup

    data = tmp_path / "data"
    restore_gate.raise_flag(data)
    nowhere = "postgresql+asyncpg://nobody:nothing@127.0.0.1:1/nothing"
    caplog.set_level(logging.WARNING, logger="finpanel")
    await startup.settle_flag(_generated(nowhere, data), base64.b64decode(KEY_A))
    assert restore_gate.is_raised(data)
    said = " ".join(r.getMessage() for r in caplog.records)
    assert "could not read the live database" in said
    assert "FINPANEL_MASTER_KEY" not in said
