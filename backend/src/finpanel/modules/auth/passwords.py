"""Password complexity rule shared by every schema that accepts a new password."""

from __future__ import annotations

import re

PASSWORD_MIN_LENGTH = 12
PASSWORD_MAX_LENGTH = 1024
_UPPER = re.compile(r"[A-Z]")
_LOWER = re.compile(r"[a-z]")
_DIGIT = re.compile(r"\d")
_SYMBOL = re.compile(r"[^A-Za-z0-9]")

COMPLEXITY_MESSAGE = (
    "Use at least 12 characters, including an uppercase letter, a lowercase letter, "
    "a digit and a symbol."
)
COMMON_MESSAGE = "This password is too common; choose something less guessable."

# The character-class rule alone accepts "Password123!". Strip everything but letters and
# compare the core word against the usual suspects, so the most predictable choices are
# refused server-side too (the browser's strength meter is guidance, not a control).
_COMMON_CORES = frozenset(
    {
        "password",
        "passwort",
        "passphrase",
        "qwerty",
        "qwertyuiop",
        "asdfgh",
        "asdfghjkl",
        "zxcvbn",
        "letmein",
        "welcome",
        "admin",
        "administrator",
        "root",
        "login",
        "master",
        "monkey",
        "dragon",
        "football",
        "baseball",
        "soccer",
        "hockey",
        "iloveyou",
        "sunshine",
        "princess",
        "shadow",
        "superman",
        "batman",
        "trustno",
        "whatever",
        "freedom",
        "starwars",
        "hello",
        "cheese",
        "computer",
        "internet",
        "secret",
        "summer",
        "winter",
        "spring",
        "autumn",
        "january",
        "february",
        "march",
        "april",
        "june",
        "july",
        "august",
        "september",
        "october",
        "november",
        "december",
        "monday",
        "friday",
        "abc",
        "abcd",
        "abcdef",
        "abcdefg",
        "aaaaaa",
        "finpanel",
        "household",
        "finance",
        "money",
        "bank",
        "banking",
    }
)
_LETTERS_ONLY = re.compile(r"[^a-z]")


def check_password_complexity(value: str) -> str:
    """Pydantic after-validator: raise ValueError with a user-facing message when weak."""
    if (
        len(value) < PASSWORD_MIN_LENGTH
        or not _UPPER.search(value)
        or not _LOWER.search(value)
        or not _DIGIT.search(value)
        or not _SYMBOL.search(value)
    ):
        raise ValueError(COMPLEXITY_MESSAGE)
    core = _LETTERS_ONLY.sub("", value.lower())
    if core in _COMMON_CORES or len(set(value)) < 5:
        raise ValueError(COMMON_MESSAGE)
    return value
