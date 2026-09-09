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
    return value
