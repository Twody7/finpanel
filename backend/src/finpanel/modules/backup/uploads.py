"""A restore's two files as they arrive: copied into a private temp dir (0700, files 0600),
capped while copying. On the api the temp dir is its tmpfs, and it only ever holds ciphertext:
decryption streams into psql (restore.py).

`receive` copies them during the request; the restore, which runs on even if the request goes
away (restore_router.py), owns the dir from then on and removes it with `discard`."""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path, PurePosixPath

from fastapi import UploadFile

from finpanel.modules.backup.restore import (
    MAX_BACKUP_BYTES,
    NOT_A_SIDECAR,
    TOO_LARGE,
    RestoreFiles,
    RestoreRefused,
)

SIDECAR_MAX_BYTES = 1024
_READ = 1024 * 1024


async def _copy(upload: UploadFile, path: Path, limit: int, refusal: RestoreRefused) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    total = 0
    try:
        while chunk := await upload.read(_READ):
            total += len(chunk)
            if total > limit:
                raise refusal
            view = memoryview(chunk)
            while view:
                view = view[os.write(fd, view) :]
    finally:
        os.close(fd)


def _shown(filename: str | None) -> str:
    """The name the browser sent, for the audit log only: its last part, at most 200 chars."""
    name = PurePosixPath((filename or "").replace("\\", "/")).name
    return name[:200] or "backup.sql.enc"


async def receive(backup: UploadFile, sidecar: UploadFile) -> RestoreFiles:
    """Both files in a new private dir. Raises RestoreRefused (too_large, not_a_sidecar) or
    whatever the copy raised (OSError: the temp space is full), and then nothing is left behind.
    Either way the uploads are closed: Starlette's spooled copies go now, not when the request
    ends minutes later."""
    work = Path(tempfile.mkdtemp(prefix="finpanel-restore-"))
    try:
        enc, mac = work / "backup.sql.enc", work / "backup.sql.enc.hmac"
        # Read at call time, so a test can lower it.
        limit = MAX_BACKUP_BYTES
        await _copy(backup, enc, limit, RestoreRefused("too_large", TOO_LARGE))
        await _copy(sidecar, mac, SIDECAR_MAX_BYTES, RestoreRefused("not_a_sidecar", NOT_A_SIDECAR))
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    finally:
        await backup.close()
        await sidecar.close()
    return RestoreFiles(enc, mac, _shown(backup.filename))


def discard(files: RestoreFiles) -> None:
    """Removes the dir `receive` made."""
    shutil.rmtree(files.backup.parent, ignore_errors=True)
