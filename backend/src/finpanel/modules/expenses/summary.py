"""Totals a person reads: a month's spending by category, and the year month by month.

Each month has exactly one source. If a spreadsheet import covers a month, its totals are the
month's figures and live transactions for that month are ignored, so nothing is counted twice.
"""

from __future__ import annotations

import uuid
from calendar import monthrange
from collections import defaultdict
from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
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
    return {c.id: c.kind for c in await categories.list_categories(session, include_archived=True)}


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


async def year_view(session: AsyncSession, household_id: uuid.UUID, year: int) -> YearOut:
    currency = (await household_service.require_household(session)).base_currency
    start, end = date(year, 1, 1), date(year, 12, 31)
    kinds = await _kinds(session)
    imported: dict[date, list[tx.CategoryTotal]] = defaultdict(list)
    for t in await imported_totals(session, household_id, start, end):
        imported[t.month].append(t)
    live: dict[date, list[tx.CategoryTotal]] = defaultdict(list)
    for t in await tx.category_totals(session, household_id, start, end, currency):
        live[t.month].append(t)
    sorted_counts = await tx.sorted_counts_by_month(session, household_id, year)
    transaction_counts = await tx.transaction_counts_by_month(session, household_id, year)
    months: list[YearMonthOut] = []
    for m in range(1, 13):
        first = date(year, m, 1)
        source: Literal["live", "imported", "empty"]
        unsorted_out = ZERO
        if first in imported:
            source, totals = "imported", imported[first]
        else:
            # Live as soon as anything is booked, not only once something is categorised: a
            # month of unsorted entries (or only transfers) still has spending to show hatched.
            last = date(year, m, monthrange(year, m)[1])
            stats = await tx.month_stats(session, household_id, first, last, currency)
            if first in live or stats.booked > 0:
                source, totals = "live", live[first]
                unsorted_out = stats.unsorted_out_total
            else:
                source, totals = "empty", []
        spent, income, net, cats = _figures(totals, kinds)
        months.append(
            YearMonthOut(
                month=first.strftime("%Y-%m"),
                source=source,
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
