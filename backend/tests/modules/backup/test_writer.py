from __future__ import annotations

import hashlib
import hmac
import os
import stat
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from finpanel.core.logging import redact_text
from finpanel.modules.backup import writer
from finpanel.modules.backup.errors import BackupError
from tests.modules.backup.conftest import PASSWORD, chunks, decrypt

NOW = datetime(2026, 10, 13, 3, 0, 0, 250_000, tzinfo=UTC)
NAME = "finpanel-auto-20261013-030000-250000.sql.enc"


def _mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


async def test_writes_the_pair_under_final_names_only(tmp_path: Path) -> None:
    written = await writer.write_backup(tmp_path, PASSWORD, chunks(b"SELECT ", b"1;\n"), NOW)
    assert written.name == NAME
    assert sorted(os.listdir(tmp_path)) == [NAME, f"{NAME}.hmac"]
    blob = (tmp_path / NAME).read_bytes()
    assert written.size == len(blob)
    assert decrypt(PASSWORD, blob) == b"SELECT 1;\n"
    mac = hmac.new(PASSWORD, blob, hashlib.sha256).hexdigest()
    assert (tmp_path / f"{NAME}.hmac").read_bytes() == f"{mac}\n".encode()
    assert _mode(tmp_path / NAME) == 0o600
    assert _mode(tmp_path / f"{NAME}.hmac") == 0o600


def test_the_name_is_utc_whatever_the_zone_of_now() -> None:
    lisbon = NOW.astimezone(timezone(timedelta(hours=1)))
    assert writer.backup_name(lisbon) == NAME
    assert writer.AUTOMATIC.match(NAME)
    assert not writer.AUTOMATIC.match(f"{NAME}\n")
    assert not writer.AUTOMATIC.match(NAME.replace("2", "\u0662"))


async def test_back_to_back_runs_in_one_second_get_their_own_names_in_run_order(
    tmp_path: Path,
) -> None:
    first = await writer.write_backup(tmp_path, PASSWORD, chunks(b"1"), NOW)
    later = NOW + timedelta(microseconds=1)
    second = await writer.write_backup(tmp_path, PASSWORD, chunks(b"2"), later)
    assert first.name != second.name
    assert sorted([second.name, first.name]) == [first.name, second.name]
    assert writer.prune(tmp_path, 1) == [first.name]
    assert sorted(os.listdir(tmp_path)) == [second.name, f"{second.name}.hmac"]


async def test_a_dump_that_fails_midway_leaves_nothing(tmp_path: Path) -> None:
    async def failing() -> AsyncIterator[bytes]:
        yield b"SELECT 1;\n"
        raise BackupError("pg_dump stopped with exit code 1: invented")

    with pytest.raises(BackupError):
        await writer.write_backup(tmp_path, PASSWORD, failing(), NOW)
    assert os.listdir(tmp_path) == []


async def test_the_sidecar_lands_first_and_goes_if_the_backup_cannot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_replace = os.replace
    targets: list[str] = []

    def replace(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        targets.append(os.fspath(dst))
        if len(targets) == 2:
            raise OSError(5, "Input/output error")
        real_replace(src, dst)

    monkeypatch.setattr(os, "replace", replace)
    with pytest.raises(OSError, match="Input/output error"):
        await writer.write_backup(tmp_path, PASSWORD, chunks(b"x"), NOW)
    assert targets[0].endswith(".hmac") and targets[1].endswith(".sql.enc")
    assert os.listdir(tmp_path) == []


async def test_never_overwrites_a_backup(tmp_path: Path) -> None:
    (tmp_path / NAME).write_bytes(b"older")
    with pytest.raises(BackupError, match="already exists"):
        await writer.write_backup(tmp_path, PASSWORD, chunks(b"x"), NOW)
    assert (tmp_path / NAME).read_bytes() == b"older"


async def test_a_missing_folder_says_it_is_not_mounted(tmp_path: Path) -> None:
    with pytest.raises(BackupError, match="isn't mounted"):
        await writer.write_backup(tmp_path / "absent", PASSWORD, chunks(b"x"), NOW)


@pytest.mark.skipif(os.geteuid() == 0, reason="root writes anywhere")
async def test_a_folder_the_worker_cannot_write_says_how_to_fix_it(tmp_path: Path) -> None:
    folder = tmp_path / "backups"
    folder.mkdir(mode=0o500)
    try:
        with pytest.raises(BackupError, match="FINPANEL_BACKUP_GID") as raised:
            await writer.write_backup(folder, PASSWORD, chunks(b"x"), NOW)
        # A folder Docker created on Linux belongs to root: chmod alone can't fix that one.
        assert 'sudo chown "$(id -u):$(id -g)" backups' in str(raised.value)
        # g+w alone leaves a folder made under a umask of 077 at 0720: no way in for the group.
        assert "chmod g+rwx backups" in str(raised.value)
        assert redact_text(str(raised.value)) == str(raised.value)
    finally:
        folder.chmod(0o700)


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads anywhere")
async def test_a_folder_the_worker_cannot_even_look_into_says_how_to_fix_it(
    tmp_path: Path,
) -> None:
    """A host folder mode 0700 owned by another uid (a `mktemp -d`, or a ./backups the worker's
    user isn't the owner of) refuses even a stat of a name in it: that is the same fix, never
    an "[Errno 13]" with the container's path."""
    folder = tmp_path / "backups"
    folder.mkdir(mode=0o000)
    try:
        with pytest.raises(BackupError, match="FINPANEL_BACKUP_GID") as raised:
            await writer.write_backup(folder, PASSWORD, chunks(b"x"), NOW, manual=True)
        assert "Errno" not in str(raised.value) and str(folder) not in str(raised.value)
    finally:
        folder.chmod(0o700)


async def test_files_go_to_the_folders_group_readable_by_it(tmp_path: Path) -> None:
    others = [g for g in os.getgroups() if g != os.getegid()]
    if not others:
        pytest.skip("this user belongs to no second group")
    os.chown(tmp_path, -1, others[0])
    written = await writer.write_backup(tmp_path, PASSWORD, chunks(b"x"), NOW)
    for name in (written.name, f"{written.name}.hmac"):
        info = (tmp_path / name).stat()
        assert info.st_gid == others[0]
        assert stat.S_IMODE(info.st_mode) == 0o640


def _pair(folder: Path, name: str) -> None:
    (folder / name).write_bytes(b"backup")
    (folder / f"{name}.hmac").write_bytes(b"mac\n")


def test_prune_keeps_the_newest_automatic_backups_and_nothing_else_moves(
    tmp_path: Path,
) -> None:
    # Both the plain stamp and the stamp with its sub-second part are automatic names.
    _pair(tmp_path, "finpanel-auto-20261001-030000.sql.enc")
    _pair(tmp_path, "finpanel-auto-20261002-030000-000001.sql.enc")
    _pair(tmp_path, "finpanel-auto-20261003-030000.sql.enc")
    _pair(tmp_path, "finpanel-20261001-120000.sql.enc")  # manual: never pruned
    (tmp_path / "finpanel-auto-20260901-030000.sql.enc.hmac").write_bytes(b"orphan\n")
    (tmp_path / "finpanel-auto-20260902-030000-123456.sql.enc.hmac").write_bytes(b"orphan\n")
    (tmp_path / ".finpanel-auto-20261004-030000.sql.enc.partial").write_bytes(b"cut")
    (tmp_path / ".finpanel-auto-20261004-030000.sql.enc.hmac.partial").write_bytes(b"cut")
    (tmp_path / ".finpanel-auto-20261005-030000-654321.sql.enc.partial").write_bytes(b"cut")
    (tmp_path / ".finpanel-auto-20261005-030000-654321.sql.enc.hmac.partial").write_bytes(b"cut")
    (tmp_path / ".finpanel-20261001-120000.sql.enc.partial").write_bytes(b"manual run")
    (tmp_path / "finpanel-auto-latest.sql.enc").write_bytes(b"someone's own")
    (tmp_path / "finpanel-auto-20200101-000000-x.sql.enc").write_bytes(b"someone's own")
    (tmp_path / "my-finpanel-auto-20200101-000000.sql.enc").write_bytes(b"someone's own")
    (tmp_path / "notes.txt").write_bytes(b"someone's own")
    # A trailing newline, and digits that aren't ASCII: names this job never writes.
    (tmp_path / "finpanel-auto-20200103-000000.sql.enc\n").write_bytes(b"someone's own")
    (tmp_path / "finpanel-auto-20200104-000000.sql.enc.hmac\n").write_bytes(b"someone's own")
    (tmp_path / ".finpanel-auto-20200104-000000.sql.enc.partial\n").write_bytes(b"own")
    arabic = "٢٠٢٧٠١٠١-٠٣٠٠٠٠"
    (tmp_path / f"finpanel-auto-{arabic}.sql.enc").write_bytes(b"someone's own")
    (tmp_path / f"finpanel-auto-{arabic}.sql.enc.hmac").write_bytes(b"someone's own")
    (tmp_path / f"finpanel-auto-2026{arabic[4:]}.sql.enc.hmac").write_bytes(b"own")
    (tmp_path / "finpanel-auto-20200101-000000.sql.enc").mkdir()
    (tmp_path / "finpanel-auto-20200102-000000.sql.enc").symlink_to(
        tmp_path / "finpanel-20261001-120000.sql.enc"
    )

    assert writer.prune(tmp_path, 2) == ["finpanel-auto-20261001-030000.sql.enc"]

    assert sorted(os.listdir(tmp_path)) == sorted(
        [
            ".finpanel-20261001-120000.sql.enc.partial",
            ".finpanel-auto-20200104-000000.sql.enc.partial\n",
            "finpanel-20261001-120000.sql.enc",
            "finpanel-20261001-120000.sql.enc.hmac",
            "finpanel-auto-20200101-000000-x.sql.enc",
            "finpanel-auto-20200101-000000.sql.enc",
            "finpanel-auto-20200102-000000.sql.enc",
            "finpanel-auto-20200103-000000.sql.enc\n",
            "finpanel-auto-20200104-000000.sql.enc.hmac\n",
            f"finpanel-auto-{arabic}.sql.enc",
            f"finpanel-auto-{arabic}.sql.enc.hmac",
            f"finpanel-auto-2026{arabic[4:]}.sql.enc.hmac",
            "finpanel-auto-20261002-030000-000001.sql.enc",
            "finpanel-auto-20261002-030000-000001.sql.enc.hmac",
            "finpanel-auto-20261003-030000.sql.enc",
            "finpanel-auto-20261003-030000.sql.enc.hmac",
            "finpanel-auto-latest.sql.enc",
            "my-finpanel-auto-20200101-000000.sql.enc",
            "notes.txt",
        ]
    )
    assert (tmp_path / "finpanel-20261001-120000.sql.enc").read_bytes() == b"backup"


def test_prune_with_keep_one_keeps_the_newest(tmp_path: Path) -> None:
    for day in (1, 2):
        _pair(tmp_path, f"finpanel-auto-2026100{day}-030000-000000.sql.enc")
    assert writer.prune(tmp_path, 1) == ["finpanel-auto-20261001-030000-000000.sql.enc"]
    assert writer.prune(tmp_path, 1) == []
    assert sorted(os.listdir(tmp_path)) == [
        "finpanel-auto-20261002-030000-000000.sql.enc",
        "finpanel-auto-20261002-030000-000000.sql.enc.hmac",
    ]


def test_prune_orders_a_plain_stamp_before_a_later_one_in_the_same_second(
    tmp_path: Path,
) -> None:
    _pair(tmp_path, "finpanel-auto-20261002-030000-000001.sql.enc")
    _pair(tmp_path, "finpanel-auto-20261002-030000.sql.enc")
    assert writer.prune(tmp_path, 1) == ["finpanel-auto-20261002-030000.sql.enc"]


def test_prune_refuses_to_keep_nothing(tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        writer.prune(tmp_path, 0)


async def test_a_manual_backup_gets_a_manual_name(tmp_path: Path) -> None:
    written = await writer.write_backup(
        tmp_path, PASSWORD, chunks(b"SELECT 1;\n"), NOW, manual=True
    )
    name = "finpanel-manual-20261013-030000-250000.sql.enc"
    assert written.name == name
    assert sorted(os.listdir(tmp_path)) == [name, f"{name}.hmac"]
    assert decrypt(PASSWORD, (tmp_path / name).read_bytes()) == b"SELECT 1;\n"


def test_prune_never_touches_a_manual_backup_and_sweeps_its_partials(tmp_path: Path) -> None:
    _pair(tmp_path, "finpanel-manual-20261001-030000-000000.sql.enc")
    for day in (2, 3):
        _pair(tmp_path, f"finpanel-auto-2026100{day}-030000-000000.sql.enc")
    (tmp_path / ".finpanel-manual-20261004-030000-000000.sql.enc.partial").write_bytes(b"cut")
    (tmp_path / ".finpanel-manual-20261004-030000-000000.sql.enc.hmac.partial").write_bytes(b"x")
    assert writer.prune(tmp_path, 1) == ["finpanel-auto-20261002-030000-000000.sql.enc"]
    assert sorted(os.listdir(tmp_path)) == [
        "finpanel-auto-20261003-030000-000000.sql.enc",
        "finpanel-auto-20261003-030000-000000.sql.enc.hmac",
        "finpanel-manual-20261001-030000-000000.sql.enc",
        "finpanel-manual-20261001-030000-000000.sql.enc.hmac",
    ]
