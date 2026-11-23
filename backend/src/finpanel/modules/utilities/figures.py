"""Price per unit and the comparisons: pure, in Decimal."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

PER_UNIT_Q = Decimal("0.0001")
ZERO = Decimal(0)


@dataclass(frozen=True)
class Change:
    base: Decimal | None
    pct: int | None


@dataclass(frozen=True)
class Changes:
    last_month: Change
    last_year: Change
    average: Change
    average_months: int


def per_unit(paid: Decimal | None, consumption: Decimal | None) -> Decimal | None:
    if paid is None or consumption is None or paid <= ZERO or consumption <= ZERO:
        return None
    return (paid / consumption).quantize(PER_UNIT_Q, rounding=ROUND_HALF_UP)


def pct(now: Decimal | None, base: Decimal | None) -> int | None:
    if now is None or base is None or base <= ZERO:
        return None
    return int(((now - base) * 100 / base).quantize(Decimal(1), rounding=ROUND_HALF_UP))


def add_months(month: date, n: int) -> date:
    index = month.year * 12 + (month.month - 1) + n
    return date(index // 12, index % 12 + 1, 1)


def _change(now: Decimal, base: Decimal | None) -> Change:
    return Change(base, pct(now, base))


def changes(series: Mapping[date, Decimal], month: date) -> Changes | None:
    """`month`'s value against last month, the same month last year and the mean of the
    twelve months before it that have a value. None when `month` itself has none."""
    now = series.get(month)
    if now is None:
        return None
    window = [v for n in range(1, 13) if (v := series.get(add_months(month, -n))) is not None]
    mean = (
        (sum(window, ZERO) / len(window)).quantize(PER_UNIT_Q, rounding=ROUND_HALF_UP)
        if window
        else None
    )
    return Changes(
        last_month=_change(now, series.get(add_months(month, -1))),
        last_year=_change(now, series.get(add_months(month, -12))),
        average=_change(now, mean),
        average_months=len(window),
    )
