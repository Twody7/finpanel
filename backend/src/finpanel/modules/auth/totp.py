from __future__ import annotations

import secrets
import time
from datetime import UTC, datetime

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from finpanel.modules.auth.models import User

ISSUER = "finpanel"
# Same Argon2id parameters as finpanel.modules.auth.service._ph (kept as a separate
# instance to avoid a circular import: service.py imports this module).
_ph = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=1)
_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"  # no ambiguous glyphs


def generate_secret() -> str:
    return pyotp.random_base32()


def provisioning_uri(secret: str, account_name: str) -> str:
    return pyotp.TOTP(secret).provisioning_uri(name=account_name, issuer_name=ISSUER)


def verify(secret: str, code: str, last_counter: int | None) -> int | None:
    """Return the accepted time-step counter, or None.

    Accepts +-1 step, never a replayed counter.
    """
    totp = pyotp.TOTP(secret)
    now = int(time.time()) // 30
    for counter in (now, now - 1, now + 1):
        if last_counter is not None and counter <= last_counter:
            continue
        for_time = datetime.fromtimestamp(counter * 30, tz=UTC)
        if totp.verify(code, for_time=for_time, valid_window=0):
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
