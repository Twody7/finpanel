"""Helpers for the backup tests: an independent decryption, so the tests never trust the
code under test to check itself."""

from __future__ import annotations

import hashlib

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes


def decrypt(password: bytes, blob: bytes) -> bytes:
    """What `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt` does with the file.

    The key and IV are derived here, not with `fileformat.derive`."""
    assert blob[:8] == b"Salted__", "missing the Salted__ header"
    material = hashlib.pbkdf2_hmac("sha256", password, blob[8:16], 600_000, dklen=48)
    decryptor = Cipher(algorithms.AES(material[:32]), modes.CBC(material[32:])).decryptor()
    unpadder = padding.PKCS7(128).unpadder()
    padded = decryptor.update(blob[16:]) + decryptor.finalize()
    return unpadder.update(padded) + unpadder.finalize()
