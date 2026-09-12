from finpanel.modules.auth.service import hash_password, needs_rehash, verify_password


def test_hash_is_argon2id_and_verifies() -> None:
    h = hash_password("correct horse")
    assert h.startswith("$argon2id$") and "m=65536,t=3,p=1" in h
    assert verify_password(h, "correct horse")
    assert not verify_password(h, "wrong")
    assert not needs_rehash(h)


def test_common_passwords_are_refused_despite_passing_the_character_classes() -> None:
    import pytest

    from finpanel.modules.auth.passwords import COMMON_MESSAGE, check_password_complexity

    for pw in ("Password123!", "Qwerty-12345678", "Welcome2026!!", "Aaaaaaaaaaa1!"):
        with pytest.raises(ValueError, match=COMMON_MESSAGE):
            check_password_complexity(pw)
    assert check_password_complexity("Correct-horse-battery-2026") == "Correct-horse-battery-2026"
