"""Months as first-of-month dates, and as the "YYYY-MM" strings the API speaks."""

from __future__ import annotations

from calendar import monthrange
from datetime import date


def first(m: str) -> date:
    year, mon = (int(p) for p in m.split("-"))
    return date(year, mon, 1)


def text(d: date) -> str:
    return d.strftime("%Y-%m")


def of(d: date) -> date:
    return d.replace(day=1)


def add(d: date, n: int) -> date:
    index = d.year * 12 + d.month - 1 + n
    return date(index // 12, index % 12 + 1, 1)


def last_day(d: date) -> date:
    return d.replace(day=monthrange(d.year, d.month)[1])
