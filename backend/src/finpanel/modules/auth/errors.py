"""How the two-factor step fails over HTTP.

Each failure has its own problem type so the sign-in page can say what happened and what to
do next without reading the English `detail`. They are only ever raised at the code step, to
someone who has just proved the password: the password step keeps one answer for every
failure, so it never tells anyone whether a username exists or is locked.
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
