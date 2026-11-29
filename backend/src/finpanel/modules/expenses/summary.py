"""Totals a person reads: a month's spending by category, and the year month by month.

Each month has exactly one source. If a spreadsheet import covers a month, its totals are the
month's figures and live transactions for that month are ignored, so nothing is counted twice.
"""

from __future__ import annotations

import uuid
from calendar import monthrange
from collections import defaultdict
from collections.abc import Collection, Iterable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses.models import ImportedMonthTotal
from finpanel.modules.expenses.rules import month_bounds
from finpanel.modules.expenses.schemas import (
    CategoryAmountOut,
    MonthSummaryOut,
    YearMonthOut,
    YearOut,
)
from finpanel.modules.household import service as household_service

ZERO = Decimal("0")


async def imported_totals(
    session: AsyncSession, household_id: uuid.UUID, date_from: date, date_to: date
) -> list[tx.CategoryTotal]:
    rows = (
        await session.execute(
            select(ImportedMonthTotal).where(
                ImportedMonthTotal.household_id == household_id,
                ImportedMonthTotal.month >= date_from,
                ImportedMonthTotal.month <= date_to,
            )
        )
    ).scalars()
    return [tx.CategoryTotal(r.month, r.category_id, r.amount) for r in rows]


async def _kinds(session: AsyncSession) -> dict[uuid.UUID, str]:
    return {
        c.id: c.kind
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
    }


def _figures(
    totals: Iterable[tx.CategoryTotal], kinds: dict[uuid.UUID, str]
) -> tuple[Decimal, Decimal, Decimal, list[CategoryAmountOut]]:
    by_cat: dict[uuid.UUID, Decimal] = defaultdict(lambda: ZERO)
    for t in totals:
        by_cat[t.category_id] += t.total
    expense = sum((v for k, v in by_cat.items() if kinds.get(k) != "income"), ZERO)
    income = sum((v for k, v in by_cat.items() if kinds.get(k) == "income"), ZERO)
    spent = -expense
    cats = [
        CategoryAmountOut(category_id=k, total=v)
        for k, v in sorted(by_cat.items(), key=lambda kv: kv[1])
    ]
    return spent, income, income - spent, cats


async def month_summary(
    session: AsyncSession, household_id: uuid.UUID, month: str
) -> MonthSummaryOut:
    currency = (await household_service.require_household(session)).base_currency
    start, end = month_bounds(month)
    kinds = await _kinds(session)
    imported = await imported_totals(session, household_id, start, end)
    totals = imported or await tx.category_totals(session, household_id, start, end, currency)
    spent, income, net, cats = _figures(totals, kinds)
    stats = await tx.month_stats(session, household_id, start, end, currency)
    return MonthSummaryOut(
        month=month,
        source="imported" if imported else "live",
        currency=currency,
        spent=spent,
        income=income,
        net=net,
        categories=cats,
        booked=stats.booked,
        sorted=stats.sorted,
        unsorted=stats.unsorted,
        unsorted_out_total=stats.unsorted_out_total,
        pending_count=stats.pending_count,
        pending_total=stats.pending_total,
        other_currency=stats.other_currency,
    )


MonthSource = Literal["imported", "live", "empty"]


@dataclass(frozen=True)
class MonthMoney:
    source: MonthSource
    totals: dict[uuid.UUID, Decimal]  # category id -> signed total (expenses negative)


def _months(start: date, end: date) -> list[date]:
    out: list[date] = []
    y, m = start.year, start.month
    while date(y, m, 1) <= end:
        out.append(date(y, m, 1))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


async def category_months(
    session: AsyncSession, household_id: uuid.UUID, start: date, end: date
) -> dict[date, MonthMoney]:
    """One entry per first-of-month in [start, end]: the month's source and category totals.

    Imported when a spreadsheet import covers the month (its totals only); else live when the
    month has a category total or any booked entry; else empty. Expenses' year view and the
    utilities page both read money here, so they cannot disagree.
    """
    currency = (await household_service.require_household(session)).base_currency
    imported: dict[date, dict[uuid.UUID, Decimal]] = defaultdict(dict)
    for t in await imported_totals(session, household_id, start, end):
        imported[t.month][t.category_id] = imported[t.month].get(t.category_id, ZERO) + t.total
    live: dict[date, dict[uuid.UUID, Decimal]] = defaultdict(dict)
    for t in await tx.category_totals(session, household_id, start, end, currency):
        live[t.month][t.category_id] = t.total
    booked = await tx.booked_counts_by_month(session, household_id, start, end)
    out: dict[date, MonthMoney] = {}
    for first in _months(start, end):
        if first in imported:
            out[first] = MonthMoney("imported", imported[first])
        elif first in live or booked.get(first, 0) > 0:
            # Live as soon as anything is booked, not only once something is categorised: a
            # month of unsorted entries (or only transfers) still has spending to show hatched.
            out[first] = MonthMoney("live", live.get(first, {}))
        else:
            out[first] = MonthMoney("empty", {})
    return out


async def first_month_for(
    session: AsyncSession, household_id: uuid.UUID, category_ids: Collection[uuid.UUID]
) -> date | None:
    """The earliest month with an imported total or a categorised booked entry in these."""
    if not category_ids:
        return None
    imported = (
        await session.execute(
            select(func.min(ImportedMonthTotal.month)).where(
                ImportedMonthTotal.household_id == household_id,
                ImportedMonthTotal.category_id.in_(list(category_ids)),
            )
        )
    ).scalar_one()
    live = await tx.first_reporting_month(session, household_id, category_ids)
    found = [m for m in (imported, live) if m is not None]
    return min(found) if found else None


async def year_view(session: AsyncSession, household_id: uuid.UUID, year: int) -> YearOut:
    currency = (await household_service.require_household(session)).base_currency
    kinds = await _kinds(session)
    money = await category_months(session, household_id, date(year, 1, 1), date(year, 12, 31))
    sorted_counts = await tx.sorted_counts_by_month(session, household_id, year)
    transaction_counts = await tx.transaction_counts_by_month(session, household_id, year)
    months: list[YearMonthOut] = []
    for m in range(1, 13):
        first = date(year, m, 1)
        found = money[first]
        unsorted_out = ZERO
        if found.source == "live":
            last = date(year, m, monthrange(year, m)[1])
            stats = await tx.month_stats(session, household_id, first, last, currency)
            unsorted_out = stats.unsorted_out_total
        spent, income, net, cats = _figures(
            (tx.CategoryTotal(first, k, v) for k, v in found.totals.items()), kinds
        )
        months.append(
            YearMonthOut(
                month=first.strftime("%Y-%m"),
                source=found.source,
                spent=spent,
                income=income,
                net=net,
                categories=cats,
                sorted_count=sorted_counts.get(m, 0),
                transaction_count=transaction_counts.get(m, 0),
                unsorted_out_total=unsorted_out,
            )
        )
    return YearOut(year=year, currency=currency, months=months)
