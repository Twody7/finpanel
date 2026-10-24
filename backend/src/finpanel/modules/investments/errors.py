"""The investments module's own problems."""

from __future__ import annotations

import math
from datetime import datetime

from finpanel.core.errors import AppError


class Unprocessable(AppError):  # noqa: N818
    status, type, title = 422, "unprocessable", "Unprocessable"


class RefreshTooSoon(AppError):  # noqa: N818
    """Refresh prices was used less than five minutes ago (Ruling 52). A rate limit like any
    other (`core.errors.RateLimited`): 429 with `Retry-After` in seconds, and `retry_at` as
    its own member so the page can say when in the person's own time."""

    status, type, title = 429, "rate-limited", "Too many requests"

    def __init__(self, allowed_at: datetime, now: datetime) -> None:
        seconds = max(1, math.ceil((allowed_at - now).total_seconds()))
        super().__init__(
            "Prices were refreshed less than five minutes ago.",
            headers={"Retry-After": str(seconds)},
            extra={"retry_at": allowed_at.isoformat()},
        )
