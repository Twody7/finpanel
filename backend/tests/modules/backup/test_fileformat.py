from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

import pytest

from finpanel.modules.backup import fileformat
from tests.modules.backup.conftest import PASSWORD, decrypt

# An invented key, and what OpenSSL 3.6 makes of it (2026-10-13):
#   PASS=$(printf '%s' "$KEY_TEXT" | openssl dgst -sha256 -r | cut -c1-64)
#   openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -S 0001020304050607 -pass env:PASS
#   (-S drops the "Salted__" header; it is prepended here, as a run without -S writes it)
#   openssl dgst -sha256 -hmac "$PASS" -r
KEY_TEXT = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="
SALT = bytes(range(8))
PLAINTEXT = b"-- finpanel backup format vector\nSELECT 1;\n"
CIPHERTEXT = bytes.fromhex(
    "53616c7465645f5f0001020304050607"
    "2597f01591c28d76b45d9240ea27a65b86778725ddbe42b8a09640c9331886a3"
    "da915d3f42799e4fa2acb9f68c8fc1e5"
)
SIDECAR = b"6c013590078b3dbf46a244c1c3f68ea688acb3f3a84e75397b48bf2ff9282c15\n"


def _openssl3() -> str | None:
    path = shutil.which("openssl")
    if path is None:
        return None
    # S603: a binary found on PATH, called with literal arguments.
    version = subprocess.run(  # noqa: S603
        [path, "version"], capture_output=True, text=True, check=False
    ).stdout
    return path if version.startswith("OpenSSL 3") else None


OPENSSL = _openssl3()


def _encrypt(data: bytes, chunk: int, salt: bytes | None = None) -> tuple[bytes, bytes]:
    enc = fileformat.Encryptor(PASSWORD, salt=salt)
    blob = b"".join(enc.update(data[i : i + chunk]) for i in range(0, len(data), chunk))
    return blob + enc.finish(), enc.sidecar()


def test_the_password_is_the_sha256_hex_of_the_key_text() -> None:
    assert fileformat.password_for(KEY_TEXT) == PASSWORD


@pytest.mark.parametrize("chunk", [1, 5, 16, 43])
def test_matches_openssl_byte_for_byte_whatever_the_chunking(chunk: int) -> None:
    blob, sidecar = _encrypt(PLAINTEXT, chunk, salt=SALT)
    assert blob == CIPHERTEXT
    assert sidecar == SIDECAR


def test_a_fresh_salt_each_time_and_a_large_stream_round_trips() -> None:
    data = os.urandom(200_000)
    first, _ = _encrypt(data, 65_536)
    second, _ = _encrypt(data, 65_536)
    for blob in (first, second):
        assert blob[:8] == b"Salted__" and (len(blob) - 16) % 16 == 0
        assert decrypt(PASSWORD, blob) == data
    assert first[8:16] != second[8:16]


def test_an_empty_dump_is_still_a_valid_file() -> None:
    blob, _ = _encrypt(b"", 1)
    assert len(blob) == 32
    assert decrypt(PASSWORD, blob) == b""


def test_the_sidecar_is_refused_before_the_last_block() -> None:
    enc = fileformat.Encryptor(PASSWORD, salt=SALT)
    enc.update(PLAINTEXT)
    with pytest.raises(RuntimeError, match="after finish"):
        enc.sidecar()


def test_the_salt_must_be_eight_bytes() -> None:
    with pytest.raises(ValueError):
        fileformat.Encryptor(PASSWORD, salt=b"short")


@pytest.mark.skipif(OPENSSL is None, reason="needs OpenSSL 3 on PATH")
def test_openssl_decrypts_and_authenticates_what_python_wrote(tmp_path: Path) -> None:
    assert OPENSSL is not None
    data = b"SELECT 'invented';\n" * 1000
    blob, sidecar = _encrypt(data, 4096)
    path = tmp_path / "x.sql.enc"
    path.write_bytes(blob)
    env = {**os.environ, "FINPANEL_TEST_PASS": PASSWORD.decode()}
    # S603: the OpenSSL found above, with literal arguments and a test-only password.
    plain = subprocess.run(  # noqa: S603
        [
            OPENSSL,
            "enc",
            "-d",
            "-aes-256-cbc",
            "-pbkdf2",
            "-iter",
            "600000",
            "-salt",
            "-pass",
            "env:FINPANEL_TEST_PASS",
            "-in",
            str(path),
        ],
        env=env,
        capture_output=True,
        check=True,
    ).stdout
    assert plain == data
    mac = subprocess.run(  # noqa: S603
        [OPENSSL, "dgst", "-sha256", "-hmac", PASSWORD.decode(), "-r", str(path)],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()[0]
    assert f"{mac}\n".encode() == sidecar


def test_the_decryptor_reads_what_the_encryptor_wrote() -> None:
    from finpanel.modules.backup.fileformat import HEADER_LEN, Decryptor

    enc = fileformat.Encryptor(PASSWORD, salt=b"\x07" * 8)
    blob = enc.update(b"SELECT 1;\n" * 1000) + enc.finish()
    dec = Decryptor(PASSWORD, blob[:HEADER_LEN])
    body = blob[HEADER_LEN:]
    assert dec.update(body[:100]) + dec.update(body[100:]) + dec.finish() == b"SELECT 1;\n" * 1000


def test_the_sidecar_check_refuses_a_changed_byte_and_another_key(tmp_path: Path) -> None:
    from finpanel.modules.backup.fileformat import password_for, sidecar_matches

    enc = fileformat.Encryptor(PASSWORD)
    path = tmp_path / "b.sql.enc"
    path.write_bytes(enc.update(b"SELECT 1;\n") + enc.finish())
    mac = enc.sidecar().decode()
    assert sidecar_matches(path, mac.upper(), PASSWORD)
    assert not sidecar_matches(path, mac, password_for("another key text"))
    data = bytearray(path.read_bytes())
    data[-1] ^= 1
    path.write_bytes(bytes(data))
    assert not sidecar_matches(path, mac, PASSWORD)
