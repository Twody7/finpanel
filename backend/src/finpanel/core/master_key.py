"""Where the master key comes from.

The master key wraps the data key that encrypts every secret at rest, and derives the
password for encrypted backups. It is resolved, in order, from:

1. `FINPANEL_MASTER_KEY` (environment) - the operator manages it themselves;
2. `FINPANEL_MASTER_KEY_FILE` - a file the operator provides (e.g. a Docker secret);
3. `<FINPANEL_DATA_DIR>/master.key` - a file finpanel generates itself on first start.

The generated file lives on its own volume, separate from the database volume, so a copy
of the database alone still reveals nothing. The setup wizard shows a generated key once so
the owner can store a copy; see the household module for that acknowledgement flow.

Beside it, a restore may leave `master.key.new` (a key it staged; the api's start settles it)
and `master.key.before-restore-<timestamp>` (a generated key a restore replaced, kept for good:
it opens that restore's safety copy). Neither is ever read as the key in use.
"""

from __future__ import annotations

import base64
import contextlib
import errno
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from finpanel.core import crypto
from finpanel.core.config import Settings

MasterKeySource = Literal["env", "file", "generated"]
GENERATED_FILENAME = "master.key"


@dataclass(frozen=True)
class MasterKey:
    # Kept out of repr: a MasterKey in a log line or a traceback's locals must not print it.
    key: bytes = field(repr=False)
    source: MasterKeySource

    @property
    def encoded(self) -> str:
        return base64.b64encode(self.key).decode()


def generated_key_path(settings: Settings) -> Path:
    return settings.data_dir / GENERATED_FILENAME


def _decode(raw: str) -> bytes:
    key = base64.b64decode(raw.strip())
    if len(key) != 32:
        raise ValueError("master key must decode to exactly 32 bytes")
    return key


def resolve(settings: Settings, *, create: bool) -> MasterKey:
    """Load the master key; with `create=True`, generate one if nothing provides it.

    Generation is an exclusive create (O_EXCL, mode 0600): when the api and worker
    containers start together, exactly one writes the file and the other reads it back.
    """
    if settings.master_key is not None and settings.master_key.get_secret_value():
        return MasterKey(_decode(settings.master_key.get_secret_value()), "env")
    if settings.master_key_file is not None:
        return MasterKey(_decode(settings.master_key_file.read_text()), "file")

    path = generated_key_path(settings)
    if path.exists():
        return MasterKey(_decode(path.read_text()), "generated")
    if not create:
        raise ValueError(
            "no master key: set FINPANEL_MASTER_KEY, FINPANEL_MASTER_KEY_FILE, "
            f"or start the api once so it can generate {path}"
        )
    path.parent.mkdir(parents=True, exist_ok=True)
    encoded = base64.b64encode(crypto.generate_key()).decode()
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        # Lost the race to a sibling container: use what it wrote.
        return MasterKey(_decode(path.read_text()), "generated")
    with os.fdopen(fd, "w") as f:
        f.write(encoded + "\n")
    return MasterKey(_decode(encoded), "generated")


STAGED_FILENAME = "master.key.new"


def parse(text: str) -> bytes:
    """A key as a person pastes it: the base64 text setup showed, with any spaces or line
    breaks around or inside it dropped. The error never quotes the text, nor chains the
    decoder's error, which could."""
    squeezed = "".join(text.split())
    try:
        key = base64.b64decode(squeezed, validate=True)
    except ValueError:
        raise ValueError("not a finpanel encryption key") from None
    if len(key) != 32:
        raise ValueError("not a finpanel encryption key")
    return key


def staged_key_path(settings: Settings) -> Path:
    return settings.data_dir / STAGED_FILENAME


def _write_key(fd: int, key: bytes) -> None:
    """The key as base64 and a newline, all of it: os.write may write less than it is given
    (a full disk, a signal), and a truncated key file would be installed as the key."""
    view = memoryview((base64.b64encode(key).decode() + "\n").encode())
    while view:
        written = os.write(fd, view)
        if written <= 0:
            raise OSError(errno.EIO, "the key file could not be written")
        view = view[written:]
    os.fsync(fd)


def stage(settings: Settings, key: bytes) -> None:
    """Writes `key` beside the generated key file, synced, for `commit_staged` to put in
    place. A restore stages before it swaps the database, so a key-data volume it can't write
    refuses the restore while nothing has changed yet. A write that fails leaves no half file."""
    path = staged_key_path(settings)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        _write_key(fd, key)
    except BaseException:
        os.close(fd)
        path.unlink(missing_ok=True)
        raise
    os.close(fd)


def _sync_dir(settings: Settings) -> None:
    with contextlib.suppress(OSError):
        dir_fd = os.open(settings.data_dir, os.O_RDONLY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)


def commit_staged(settings: Settings) -> None:
    """The staged key becomes the generated key (one rename in the same directory)."""
    os.replace(staged_key_path(settings), generated_key_path(settings))
    _sync_dir(settings)


KEPT_PREFIX = "master.key.before-restore-"
# A backup's UTC timestamp, as writer.backup_name writes it: never a path, never empty.
_KEPT_STAMP = re.compile(r"\A[0-9]{8}-[0-9]{6}-[0-9]{6}\Z")


def kept_key_path(settings: Settings, stamp: str) -> Path:
    if not _KEPT_STAMP.fullmatch(stamp):
        raise ValueError("not a backup timestamp")
    return settings.data_dir / f"{KEPT_PREFIX}{stamp}"


def keep_generated(settings: Settings, stamp: str) -> Path:
    """Copies the generated key, as it is now, to `master.key.before-restore-<stamp>` beside it:
    a restore that replaces it keeps it, named after the safety copy it opens. Same directory
    and mode (0600) as `master.key`, synced, created exclusively (an existing copy is never
    overwritten). finpanel never removes it, and `resolve` and the start-up clean-up never read
    it. A write that fails leaves no half file. Returns the path; the key is never logged."""
    path = kept_key_path(settings, stamp)
    key = _decode(generated_key_path(settings).read_text())
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        os.fchmod(fd, 0o600)
        _write_key(fd, key)
    except BaseException:
        os.close(fd)
        path.unlink(missing_ok=True)
        raise
    os.close(fd)
    _sync_dir(settings)
    return path


def discard_staged(settings: Settings) -> None:
    staged_key_path(settings).unlink(missing_ok=True)
