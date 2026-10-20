"""Helpers for the backup tests: an independent decryption, so the tests never trust the
code under test to check itself, and the values the backup tests share."""

from __future__ import annotations

import hashlib
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import FastAPI

from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.models import Setting
from finpanel.worker.runner import JobContext
from tests.modules.expenses.conftest import csrf  # noqa: F401 (re-exported for this package)
from tests.modules.gdrive.conftest import fake_drive  # noqa: F401 (a fixture for this package)

# The backup password of an invented key (test_fileformat's KEY_TEXT): sha256 hex of its text.
PASSWORD = b"9d7032a81a4759803fd46d974e594bcd4f7a3b8a5c07270e58e9e12c14fd4cf0"


def decrypt(password: bytes, blob: bytes) -> bytes:
    """What `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt` does with the file.

    The key and IV are derived here, not with `fileformat.derive`."""
    assert blob[:8] == b"Salted__", "missing the Salted__ header"
    material = hashlib.pbkdf2_hmac("sha256", password, blob[8:16], 600_000, dklen=48)
    decryptor = Cipher(algorithms.AES(material[:32]), modes.CBC(material[32:])).decryptor()
    unpadder = padding.PKCS7(128).unpadder()
    padded = decryptor.update(blob[16:]) + decryptor.finalize()
    return unpadder.update(padded) + unpadder.finalize()


async def chunks(*parts: bytes) -> AsyncIterator[bytes]:
    for part in parts:
        yield part


def fake_pg_dump(folder: Path, body: str) -> Path:
    """A shell script standing in for pg_dump: real process, no network, invented output."""
    folder.mkdir(parents=True, exist_ok=True)
    script = folder / "pg_dump"
    script.write_text(f"#!/bin/sh\n{body}\n")
    script.chmod(0o700)
    return script


def job_ctx(app: FastAPI, folder: Path, pg_dump: Path, **overrides: Any) -> JobContext:
    """The worker's context, pointed at a test folder and a stand-in pg_dump."""
    settings = app.state.settings.model_copy(
        update={"backups_path": folder, "pg_dump": str(pg_dump), **overrides}
    )
    return JobContext(app.state.session_factory, settings, app.state.data_keys)


async def add_run(
    app: FastAPI,
    status: str,
    *,
    created_ago: timedelta,
    finished_ago: timedelta | None = None,
    error: str | None = None,
    meta: dict[str, Any] | None = None,
) -> None:
    now = datetime.now(UTC)
    async with app.state.session_factory() as s:
        s.add(
            JobRun(
                job_name="backup.run",
                status=status,
                created_at=now - created_ago,
                started_at=None if status == "queued" else now - created_ago,
                finished_at=None if finished_ago is None else now - finished_ago,
                error=error,
                metadata_=meta or {},
            )
        )
        await s.commit()


async def store_raw(app: FastAPI, key: str, value: object, *, ago: timedelta | None = None) -> None:
    """Writes a setting as an older release or a hand edit might have, past its validator,
    stored `ago` before now (default: now)."""
    async with app.state.session_factory() as s:
        row = Setting(key=key, value_plain=value, is_secret=False)
        if ago is not None:
            row.created_at = row.updated_at = datetime.now(UTC) - ago
        s.add(row)
        await s.commit()
