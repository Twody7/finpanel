"""Helpers for the backup tests: an independent decryption, so the tests never trust the
code under test to check itself, and the values the backup tests share."""

from __future__ import annotations

import hashlib
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import FastAPI

from finpanel.worker.runner import JobContext
from tests.modules.expenses.conftest import csrf  # noqa: F401 (re-exported for this package)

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
