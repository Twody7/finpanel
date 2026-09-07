from __future__ import annotations

import secrets
import time
from datetime import datetime

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from finpanel.modules.auth.models import User

ISSUER = "finpanel"
_ph = PasswordHasher(time_cost=2, memory_cost=32768, parallelism=1)
_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # no ambiguous glyphs


def generate_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, email: str) -> str:
    # pyotp percent-encodes the account name (ana@example.com -> dave%40example.com);
    # "@" is safe unencoded in this position and callers/tests expect the plain email.
    uri = pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name=ISSUER)
    return uri.replace("%40", "@")


def verify(secret: str, code: str, last_counter: int | None) -> int | None:
    """Return the accepted time-step counter, or None.

    Accepts +-1 step, never a replayed counter.
    """
    totp = pyotp.TOTP(secret)
    now = int(time.time()) // 30
    for counter in (now, now - 1, now + 1):
        if last_counter is not None and counter <= last_counter:
            continue
        if totp.verify(code, for_time=datetime.fromtimestamp(counter * 30), valid_window=0):
            return counter
    return None


def generate_recovery_codes(n: int = 10) -> list[str]:
    def chunk() -> str:
        return "".join(secrets.choice(_ALPHABET) for _ in range(4))

    return [f"{chunk()}-{chunk()}-{chunk()}" for _ in range(n)]


def hash_code(code: str) -> str:
    return _ph.hash(code.strip().lower())


def consume_recovery_code(user: User, code: str) -> bool:
    """Remove and accept the first matching hash. Mutates user.recovery_codes_hash."""
    for i, h in enumerate(user.recovery_codes_hash):
        try:
            if _ph.verify(h, code.strip().lower()):
                remaining = user.recovery_codes_hash[:i] + user.recovery_codes_hash[i + 1 :]
                user.recovery_codes_hash = remaining
                return True
        except VerifyMismatchError:
            continue
    return False
