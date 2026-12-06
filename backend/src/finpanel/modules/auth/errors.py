"""How the two-factor step, and a first sign-in out of time, fail over HTTP.

Each failure has its own problem type so the sign-in page can say what happened and what to
do next without reading the English `detail`. They are only ever raised to someone who has
just proved the password (at the code step, or past a first sign-in's deadline): every wrong
password keeps one answer, so it never tells anyone whether a username exists or is locked.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime

from finpanel.core.deps import pre_auth_delete_header
from finpanel.core.errors import AppError, Unauthorized


class TotpExpiredError(Unauthorized):
    """No pre-auth window: the cookie is missing, or its token is unknown, used or expired."""

    type, title = "totp-expired", "Sign-in timed out"

    def __init__(self) -> None:
        super().__init__(
            "Your sign-in timed out. Enter your password again.",
            headers=pre_auth_delete_header(),
        )


class TotpInvalidError(Unauthorized):
    """A wrong, replayed or unknown code. The window is spent either way."""

    type, title = "totp-invalid", "Code not accepted"

    def __init__(self) -> None:
        super().__init__(
            "That code wasn't accepted. Enter your password again, then use the current code "
            "from your authenticator app. If it keeps failing, check that your phone's time is "
            "set automatically, or use a recovery code.",
            headers=pre_auth_delete_header(),
        )


class AccountLockedError(AppError):
    """Too many failures. `locked_until` is its own member so the page can show it in the
    person's locale; `Retry-After` says the same in seconds."""

    status, type, title = 423, "account-locked", "Account locked"

    def __init__(self, until: datetime) -> None:
        seconds = max(1, math.ceil((until - datetime.now(UTC)).total_seconds()))
        super().__init__(
            "Too many failed attempts. Try again later.",
            headers={**pre_auth_delete_header(), "Retry-After": str(seconds)},
            extra={"locked_until": until.isoformat()},
        )


class SignInExpiredError(Unauthorized):
    """A first sign-in (new password and 2FA) left unfinished past its deadline. Told only once
    the password is proved, at sign-in, or to a session already open."""

    type, title = "sign-in-expired", "Sign-in not finished in time"

    def __init__(self, headers: dict[str, str] | None = None) -> None:
        super().__init__(
            "Your first sign-in wasn't finished in time. Ask someone in your household to reset "
            "your sign-in for a new temporary password.",
            headers=headers,
        )


class SessionEndedError(Unauthorized):
    """The session was signed out on the server while in use (five wrong passwords asked
    again, or signed out elsewhere while a request waited): its own type, so the page goes to
    sign-in at once."""

    type, title = "session-ended", "Signed out"

    def __init__(self, *, wrong_passwords: bool) -> None:
        super().__init__(
            "Too many wrong passwords: this browser was signed out. Sign in again."
            if wrong_passwords
            else "This browser was signed out. Sign in again."
        )
