"""Plumbing the three adapters share: the timeout, numbers and JSON read without floats."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from finpanel.core.http import request

TIMEOUT_S = 15.0
# A price source's answer: at most 5 MB once decoded, within 30 s in all (httpx's timeout is per
# read, so a trickled answer never trips it).
MAX_BODY_BYTES = 5_000_000
DEADLINE_S = 30.0
# No price, rate, unit count or time a provider sends is beyond 10^±30 or 40 digits long. JSON
# parses `1e999999999` as a finite Decimal, and int() or format() of it would hold the event
# loop for hours building its digits: such a number is no number.
MAX_EXPONENT = 30
MAX_DIGITS = 40
# A moment is after 1970 and before the year 3000, in seconds.
_LAST_SECOND = 32_503_680_000


def decimal(value: Any) -> Decimal | None:
    """A finite Decimal within 10^±30 and 40 digits from a JSON number or numeric string; None
    for anything else. A zero is plain 0, whatever exponent it was written with."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        out = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    if not out.is_finite():
        return None
    if out.is_zero():
        return Decimal(0)
    if abs(out.adjusted()) > MAX_EXPONENT or len(out.as_tuple().digits) > MAX_DIGITS:
        return None
    return out


def moment(stamp: Decimal | None, *, per_second: int = 1) -> datetime | None:
    """The UTC moment a Unix timestamp (in seconds, or `per_second` parts of one) names; None
    when there is none or it isn't between 1970 and the year 3000."""
    if stamp is None or not 0 < stamp < _LAST_SECOND * per_second:
        return None
    try:
        return datetime.fromtimestamp(int(stamp) / per_second, UTC)
    except (OverflowError, ValueError, OSError):
        return None


async def get(client: httpx.AsyncClient, url: str, **kwargs: Any) -> httpx.Response:
    """A GET to a price source within its size and time bounds; an `httpx.HTTPError` else."""
    return await request(
        client, "GET", url, max_bytes=MAX_BODY_BYTES, deadline=DEADLINE_S, **kwargs
    )


def body(response: httpx.Response) -> Any:
    """The JSON body with every number as a Decimal, so a tiny price keeps each digit.
    Raises ValueError when it isn't JSON."""
    return json.loads(response.content, parse_float=Decimal)


def retry_after(response: httpx.Response) -> int | None:
    value = response.headers.get("Retry-After", "").strip()
    return int(value) if value.isdigit() else None
