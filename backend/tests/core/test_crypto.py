import pytest

from finpanel.core.crypto import DecryptionError, decrypt, encrypt, generate_key, key_id


def test_round_trip() -> None:
    k = generate_key()
    blob = encrypt(k, b"hello", b"setting:x")
    assert blob != b"hello" and len(blob) == 12 + 5 + 16
    assert decrypt(k, blob, b"setting:x") == b"hello"


def test_aad_is_bound() -> None:
    k = generate_key()
    blob = encrypt(k, b"hello", b"setting:x")
    with pytest.raises(DecryptionError):
        decrypt(k, blob, b"setting:y")


def test_wrong_key_fails() -> None:
    blob = encrypt(generate_key(), b"hello", b"a")
    with pytest.raises(DecryptionError):
        decrypt(generate_key(), blob, b"a")


def test_nonces_differ() -> None:
    k = generate_key()
    assert encrypt(k, b"x", b"a") != encrypt(k, b"x", b"a")


def test_key_id_is_stable_and_short() -> None:
    k = generate_key()
    assert key_id(k) == key_id(k) and len(key_id(k)) == 16
