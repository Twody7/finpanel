"""The backup file format, byte for byte what `deploy/backup/finpanel-backup.sh` (and the
host scripts before it) write, so `docker compose run --rm restore` and the legacy
restore.sh read the worker's backups:

    password   the sha256 hex digest of the master key's base64 text: 64 ASCII characters
    .sql.enc   b"Salted__" + 8-byte salt + AES-256-CBC of the PKCS#7-padded pg_dump, with key
               and IV the 48 bytes of PBKDF2-HMAC-SHA256(password, salt, 600000): what
               `openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt` writes
    .hmac      the lowercase hex HMAC-SHA256 of the whole .sql.enc keyed with the password,
               and a newline

The format is frozen: changing anything here strands every backup ever made.
`scripts/tests/backup-roundtrip.sh` holds it to both restore tools. `Decryptor`, `mac_of` and
`sidecar_matches` (the in-app restore's) only read it.
"""

from __future__ import annotations

import hashlib
import hmac
import os
from pathlib import Path

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

MAGIC = b"Salted__"
SALT_LEN = 8
ITERATIONS = 600_000
_BLOCK_BITS = 128
HEADER_LEN = len(MAGIC) + SALT_LEN
_READ = 1024 * 1024


def password_for(master_key_text: str) -> bytes:
    """The backup password: `printf '%s' "$key" | sha256sum | cut -c1-64`."""
    return hashlib.sha256(master_key_text.encode("ascii")).hexdigest().encode("ascii")


def derive(password: bytes, salt: bytes) -> tuple[bytes, bytes]:
    """The AES key and IV, as `openssl enc -pbkdf2 -iter 600000` derives them (its default
    digest is sha256)."""
    material = hashlib.pbkdf2_hmac("sha256", password, salt, ITERATIONS, dklen=48)
    return material[:32], material[32:]


class Encryptor:
    """Plaintext in, file bytes out, keeping the HMAC of every byte handed out.

    Constructing one runs the 600000-iteration PBKDF2: build it off the event loop
    (`asyncio.to_thread`). The 64-byte password is exactly SHA-256's block size, so it is the
    HMAC key as is, as `openssl dgst -hmac` uses it.
    """

    def __init__(self, password: bytes, salt: bytes | None = None) -> None:
        self._salt = os.urandom(SALT_LEN) if salt is None else salt
        if len(self._salt) != SALT_LEN:
            raise ValueError("the salt is 8 bytes")
        key, iv = derive(password, self._salt)
        self._cipher = Cipher(algorithms.AES(key), modes.CBC(iv)).encryptor()
        self._padder = padding.PKCS7(_BLOCK_BITS).padder()
        self._mac = hmac.new(password, digestmod=hashlib.sha256)
        self._header_sent = False
        self._finished = False

    def _emit(self, data: bytes) -> bytes:
        if not self._header_sent:
            data = MAGIC + self._salt + data
            self._header_sent = True
        self._mac.update(data)
        return data

    def update(self, plaintext: bytes) -> bytes:
        return self._emit(self._cipher.update(self._padder.update(plaintext)))

    def finish(self) -> bytes:
        last = self._emit(self._cipher.update(self._padder.finalize()) + self._cipher.finalize())
        self._finished = True
        return last

    def sidecar(self) -> bytes:
        """The .hmac file's contents. Before finish() it would cover a truncated file."""
        if not self._finished:
            raise RuntimeError("the sidecar is only known after finish()")
        return f"{self._mac.hexdigest()}\n".encode("ascii")


class Decryptor:
    """File bytes in, plaintext out: what `openssl enc -d` does with a backup. `header` is the
    file's first 16 bytes. Constructing one runs the PBKDF2: build it off the event loop."""

    def __init__(self, password: bytes, header: bytes) -> None:
        if len(header) != HEADER_LEN or not header.startswith(MAGIC):
            raise ValueError("not a backup file")
        key, iv = derive(password, header[len(MAGIC) :])
        self._cipher = Cipher(algorithms.AES(key), modes.CBC(iv)).decryptor()
        self._unpadder = padding.PKCS7(_BLOCK_BITS).unpadder()

    def update(self, data: bytes) -> bytes:
        return self._unpadder.update(self._cipher.update(data))

    def finish(self) -> bytes:
        """Raises ValueError for a file whose padding is wrong (damaged, or another key)."""
        return self._unpadder.update(self._cipher.finalize()) + self._unpadder.finalize()


def mac_of(path: Path, password: bytes) -> str:
    """The .hmac a backup file should have, read in chunks (a backup never sits whole in memory)."""
    mac = hmac.new(password, digestmod=hashlib.sha256)
    with path.open("rb") as f:
        while chunk := f.read(_READ):
            mac.update(chunk)
    return mac.hexdigest()


def sidecar_matches(path: Path, sidecar_text: str, password: bytes) -> bool:
    expected = sidecar_text.strip().lower()
    # compare_digest takes ASCII text only; anything else is no .hmac finpanel wrote.
    return expected.isascii() and hmac.compare_digest(mac_of(path, password), expected)
