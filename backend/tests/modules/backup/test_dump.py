from __future__ import annotations

import asyncio
import shutil
import subprocess
from contextlib import aclosing
from pathlib import Path

import pytest

from finpanel.modules.backup import dump
from finpanel.modules.backup.errors import BackupError
from tests.modules.backup.conftest import fake_pg_dump

URL = "postgresql+asyncpg://invented_user:invented-db-pass@db:5432/invented_db"


async def _all(url: str, binary: str) -> bytes:
    async with aclosing(dump.pg_dump(url, binary)) as stream:
        return b"".join([chunk async for chunk in stream])


async def test_pg_dump_gets_libpq_variables_and_nothing_of_finpanels(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("FINPANEL_MASTER_KEY", "invented-master-key-text")
    script = fake_pg_dump(tmp_path, "printf 'ARG %s\\n' \"$@\"\nenv | sed 's/^/ENV /'")
    out = (await _all(URL, str(script))).decode()
    args = [line[4:] for line in out.splitlines() if line.startswith("ARG ")]
    # A table lock pg_dump can't get within 5 minutes fails the run instead of leaving it
    # "running" (and the worker's queue behind it) for as long as the lock is held.
    assert args == [
        "--no-password",
        "--lock-wait-timeout=5min",
        "--exclude-table-data=public.job_run",
    ]
    assert "ENV PGHOST=db" in out and "ENV PGPORT=5432" in out
    assert "ENV PGUSER=invented_user" in out and "ENV PGDATABASE=invented_db" in out
    assert "ENV PGPASSWORD=invented-db-pass" in out  # the environment, never an argument
    assert "invented-db-pass" not in " ".join(args)
    assert "FINPANEL_" not in out and "invented-master-key-text" not in out


async def test_a_failing_pg_dump_says_why(tmp_path: Path) -> None:
    script = fake_pg_dump(tmp_path, "echo 'connection to server failed' >&2\nexit 2")
    with pytest.raises(BackupError, match="exit code 2: connection to server failed"):
        await _all(URL, str(script))


async def test_a_missing_pg_dump_says_to_rebuild(tmp_path: Path) -> None:
    with pytest.raises(BackupError, match="docker compose up -d --build"):
        await _all(URL, str(tmp_path / "nowhere" / "pg_dump"))


async def test_a_consumer_that_gives_up_stops_pg_dump_and_its_children(tmp_path: Path) -> None:
    # Not exec'd: `yes` is the shell's child and holds the pipes, which only a kill of the
    # whole process group releases. Without it the close would wait for ever: the timeout
    # turns that hang into a failure (TimeoutError, not "disk full").
    script = fake_pg_dump(tmp_path, "yes 'SELECT 1;'")
    with pytest.raises(RuntimeError, match="disk full"):
        async with asyncio.timeout(10), aclosing(dump.pg_dump(URL, str(script))) as stream:
            async for _ in stream:
                raise RuntimeError("disk full")


async def test_a_consumer_that_gives_up_after_awaiting_still_stops_pg_dump(
    tmp_path: Path,
) -> None:
    # While the consumer awaits, the reader buffers past its limit and pauses stdout. Then
    # the end of the pipe is only seen if the close reads it: without that, the close waits
    # for ever for a process that is long dead.
    script = fake_pg_dump(tmp_path, "yes 'SELECT 1;'")
    with pytest.raises(RuntimeError, match="disk full"):
        async with asyncio.timeout(10), aclosing(dump.pg_dump(URL, str(script))) as stream:
            async for _ in stream:
                await asyncio.sleep(0.2)
                raise RuntimeError("disk full")


def _pg_dump_16() -> str | None:
    path = shutil.which("pg_dump")
    if path is None:
        return None
    # S603: a binary found on PATH, with a literal argument.
    out = subprocess.run(  # noqa: S603
        [path, "--version"], capture_output=True, text=True, check=False
    ).stdout
    return path if "(PostgreSQL) 16." in out else None


PG_DUMP_16 = _pg_dump_16()


@pytest.mark.skipif(PG_DUMP_16 is None, reason="needs pg_dump 16 on PATH")
async def test_the_real_pg_dump_dumps_the_schema_without_job_history(pg_url: str) -> None:
    assert PG_DUMP_16 is not None
    out = (await _all(pg_url, PG_DUMP_16)).decode()
    assert "CREATE TABLE public.job_run" in out
    assert "COPY public.job_run" not in out
