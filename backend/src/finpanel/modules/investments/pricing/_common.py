"""Plumbing the three adapters share: the timeout, numbers and JSON read without floats."""

from __future__ import annotations

import json
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

TIMEOUT_S = 15.0
# Markets that quote in a currency's hundredth: London's pence (GBp, GBX), Johannesburg's
# cents (ZAc) and Tel Aviv's agorot (ILA). finpanel keeps prices in the main unit.
MINOR_UNITS = {"GBp": "GBP", "GBX": "GBP", "GBx": "GBP", "ZAc": "ZAR", "ZAC": "ZAR", "ILA": "ILS"}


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


def main_unit(currency: str) -> str:
    return MINOR_UNITS.get(currency, currency.upper())


def in_main_unit(price: Decimal, currency: str) -> tuple[Decimal, str]:
    """A price in pence (GBp, GBX) is divided by 100 and said in GBP; likewise ZAc, ILA."""
    if currency in MINOR_UNITS:
        return price / 100, MINOR_UNITS[currency]
    return price, currency.upper()
