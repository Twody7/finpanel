from finpanel.modules.auth.service import hash_password, needs_rehash, verify_password


def test_hash_is_argon2id_and_verifies() -> None:
    h = hash_password("correct horse")
    assert h.startswith("$argon2id$") and "m=65536,t=3,p=1" in h
    assert verify_password(h, "correct horse")
    assert not verify_password(h, "wrong")
    assert not needs_rehash(h)
