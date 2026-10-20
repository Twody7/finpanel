"""One automatic backup into the backups folder, and pruning the old ones.

A backup appears under its final name only once it is complete. The dump is encrypted into
`.<name>.partial` and its sidecar into `.<name>.hmac.partial`, both synced to disk, then
renamed: the sidecar first, so a `.sql.enc` never exists without its `.hmac`. Whatever fails,
this run's files go; a run killed outright leaves only hidden `.partial` files, which the
next successful run sweeps.

Filesystem calls live in the small synchronous helpers, so the coroutine only orchestrates.
"""

from __future__ import annotations

import asyncio
import contextlib
import errno
import os
import re
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path

from finpanel.modules.backup.errors import NOT_MOUNTED, NOT_WRITABLE, BackupError
from finpanel.modules.backup.fileformat import Encryptor

PREFIX = "finpanel-auto-"
# The safety copy a restore takes first: never counted towards Keep, never pruned, never sent
# to Google Drive, so "you can go back" stays true however many backups follow.
MANUAL_PREFIX = "finpanel-manual-"
# UTC date and time, then the microseconds: two runs in the same second (two Run now clicks
# processed back to back) get their own names, and the names still sort in run order. The
# plain YYYYMMDD-HHMMSS stamp, without them, is an automatic name too. Restore takes any
# name, so both read back with `docker compose run --rm restore backups/<name>`.
# Anchored with \A and \Z, not ^ and $, which also take a name ending in "\n"; [0-9], not
# \d, which takes any script's digits. Names finpanel never wrote are never pruned.
_STAMP = r"([0-9]{8}-[0-9]{6})(?:-([0-9]{6}))?"
AUTOMATIC = re.compile(rf"\Afinpanel-auto-{_STAMP}\.sql\.enc\Z")
# Shared with offsite.py: Drive retention matches exactly these names.
SIDECAR = re.compile(rf"\Afinpanel-auto-{_STAMP}\.sql\.enc\.hmac\Z")
# What a killed run of either kind leaves behind.
_PARTIAL = re.compile(rf"\A\.finpanel-(?:auto|manual)-{_STAMP}\.sql\.enc(?:\.hmac)?\.partial\Z")


@dataclass(frozen=True)
class Written:
    name: str
    size: int


def backup_name(now: datetime, *, manual: bool = False) -> str:
    """finpanel-auto-<UTC timestamp>-<microseconds>.sql.enc (finpanel-manual-… for a restore's
    safety copy); the backup service's are finpanel-<timestamp>.sql.enc."""
    prefix = MANUAL_PREFIX if manual else PREFIX
    return f"{prefix}{now.astimezone(UTC):%Y%m%d-%H%M%S-%f}.sql.enc"


def age(name: str) -> tuple[str, str]:
    """An automatic name's place in time: a plain stamp counts as its second's start."""
    match = AUTOMATIC.fullmatch(name)
    assert match is not None
    return match.group(1), match.group(2) or "000000"


@contextlib.contextmanager
def _folder_errors() -> Iterator[None]:
    """The folder's own refusals, worded for the household: a run's error reaches the Backups
    tab, the bell and a restore's refusal, so never an "[Errno 13]" with the worker's path."""
    try:
        yield
    except OSError as exc:
        if exc.errno == errno.ENOENT:
            raise BackupError(NOT_MOUNTED) from exc
        if exc.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
            raise BackupError(NOT_WRITABLE) from exc
        raise


def _create(path: Path) -> int:
    with _folder_errors():
        return os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)


def _share_with_folder_group(fd: int, folder: Path) -> None:
    """On Linux, hand the file to the backups folder's group, readable by it.

    The worker's user is not the host's, so this is how the host user gets to read (and copy
    off-site) what the worker wrote: docs/guides/backups.md, "On Linux". Where the folder's group is
    the worker's own, or one it isn't in (Docker Desktop), the file stays 0600. A refusal
    (an unusual mount) leaves it 0600 too: the backup itself is still good.
    """
    gid = os.stat(folder).st_gid
    if gid != os.getegid() and gid in os.getgroups():
        with contextlib.suppress(OSError):
            os.fchown(fd, -1, gid)
            os.fchmod(fd, 0o640)


def _write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view) :]


def _write_sidecar(path: Path, folder: Path, content: bytes) -> None:
    fd = _create(path)
    try:
        _share_with_folder_group(fd, folder)
        _write_all(fd, content)
        os.fsync(fd)
    finally:
        os.close(fd)


def _publish(tmp: Path, tmp_sidecar: Path, final: Path, sidecar: Path) -> None:
    os.replace(tmp_sidecar, sidecar)
    try:
        os.replace(tmp, final)
    except BaseException:
        sidecar.unlink(missing_ok=True)
        raise
    # The files are complete either way; this only makes the renames durable.
    with contextlib.suppress(OSError):
        dir_fd = os.open(final.parent, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)


def _discard(*paths: Path) -> None:
    for path in paths:
        path.unlink(missing_ok=True)


def _taken(*paths: Path) -> bool:
    # A folder the worker can't search (mode 0700, another uid's) refuses even this look,
    # before anything is created: the same fix as a folder it can't write to.
    with _folder_errors():
        return any(path.exists() or path.is_symlink() for path in paths)


async def write_backup(
    folder: Path,
    password: bytes,
    chunks: AsyncIterator[bytes],
    now: datetime,
    *,
    manual: bool = False,
) -> Written:
    """Encrypts `chunks` into a new backup in `folder`, automatic unless `manual`; see the
    module docstring."""
    name = backup_name(now, manual=manual)
    final, sidecar = folder / name, folder / f"{name}.hmac"
    tmp, tmp_sidecar = folder / f".{name}.partial", folder / f".{name}.hmac.partial"
    if _taken(final, sidecar):
        raise BackupError(f"backups/{name} already exists")
    encryptor = await asyncio.to_thread(Encryptor, password)
    fd = _create(tmp)
    try:
        try:
            _share_with_folder_group(fd, folder)
            async for chunk in chunks:
                _write_all(fd, encryptor.update(chunk))
            _write_all(fd, encryptor.finish())
            await asyncio.to_thread(os.fsync, fd)
            size = os.fstat(fd).st_size
        finally:
            os.close(fd)
        _write_sidecar(tmp_sidecar, folder, encryptor.sidecar())
        _publish(tmp, tmp_sidecar, final, sidecar)
    except BaseException:
        _discard(tmp, tmp_sidecar)
        raise
    return Written(name, size)


def prune(folder: Path, keep: int) -> list[str]:
    """Deletes the automatic backups beyond the newest `keep`, with their sidecars, plus
    automatic sidecars whose backup is gone and partial files a killed run left behind.

    Only regular files with the names this job writes are touched: manual backups, other
    names, folders and symlinks never are. Call it after a successful run only, so a failing
    schedule never eats into the backups that worked. Names sort by their UTC timestamp.
    """
    if keep < 1:
        raise ValueError("keep at least one backup")
    files = {p.name: p for p in folder.iterdir() if p.is_file() and not p.is_symlink()}
    backups = sorted((name for name in files if AUTOMATIC.fullmatch(name)), key=age)
    doomed = backups[:-keep]
    for name in doomed:
        _discard(folder / name, folder / f"{name}.hmac")
    for name, path in files.items():
        orphan = SIDECAR.fullmatch(name) and name.removesuffix(".hmac") not in backups
        if orphan or _PARTIAL.fullmatch(name):
            path.unlink(missing_ok=True)
    return doomed
