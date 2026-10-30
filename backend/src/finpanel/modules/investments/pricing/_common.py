"""Plumbing the three adapters share: the timeout, numbers and JSON read without floats."""

from __future__ import annotations

import json
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

TIMEOUT_S = 15.0


def decimal(value: Any) -> Decimal | None:
    """A finite Decimal from a JSON number or numeric string; None for anything else."""
    if isinstance(value, bool) or value is None:
        return None
    try:
        out = value if isinstance(value, Decimal) else Decimal(str(value).strip())
    except (InvalidOperation, ValueError):
        return None
    return out if out.is_finite() else None


def body(response: httpx.Response) -> Any:
    """The JSON body with every number as a Decimal, so a tiny price keeps each digit.
    Raises ValueError when it isn't JSON."""
    return json.loads(response.content, parse_float=Decimal)


def retry_after(response: httpx.Response) -> int | None:
    value = response.headers.get("Retry-After", "").strip()
    return int(value) if value.isdigit() else None
