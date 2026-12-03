from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import tracker_facts
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.household import service as household_service
from finpanel.modules.trackers.models import Tracker
from finpanel.modules.trackers.schemas import CategoryFigure, FigureSlot, TrackerFiguresOut

ZERO = Decimal("0")
Side = Literal["in", "out"]
# A page that spans more months than this charts one bar (pair) per year.
MAX_MONTHLY_SLOTS = 24


def _months(first: date, last: date) -> list[date]:
    n = (last.year - first.year) * 12 + last.month - first.month + 1
    return [
        date(first.year + (first.month - 1 + i) // 12, (first.month - 1 + i) % 12 + 1, 1)
        for i in range(n)
    ]


async def build(
    session: AsyncSession, household_id: uuid.UUID, tracker: Tracker, period: str
) -> TrackerFiguresOut:
    """A tracker's page figures for `period` ("all" or a counts-in year), in the base currency.

    Entries without a date count in All time's totals and `by_category` only: never in
    `series`, `years`, `first_month` or a year.

    Categorised entries take the side of their category's kind (income in, expense out);
    uncategorised ones, which only own accounts hold, the tracker's one side, or by sign for
    a "both" tracker. "In" is the signed sum of the in side, "out" the negated sum of the out
    side, so a refund lowers what was spent and a month can stay negative.
    """
    facts = await tracker_facts.get(session, household_id)
    currency = (await household_service.require_household(session)).base_currency
    tracker_categories = await categories.list_categories(
        session, include_archived=True, trackers=tracker.id
    )
    kind_of = {c.id: c.kind for c in tracker_categories}
    name_of = {c.id: c.name for c in tracker_categories}
    account_ids = sorted(a for a, t in facts.account_tracker.items() if t == tracker.id)
    year = None if period == "all" else int(period)
    sums = await tx.tracker_sums(
        session,
        household_id,
        category_ids=list(kind_of),
        account_ids=account_ids,
        currency=currency,
        year=year,
    )
    stats = await tx.tracker_stats(
        session,
        household_id,
        category_ids=list(kind_of),
        account_ids=account_ids,
        currency=currency,
        year=year,
    )

    def side_of(category_id: uuid.UUID | None, positive: bool) -> Side:
        if category_id is not None:
            return "in" if kind_of.get(category_id) == "income" else "out"
        return "in" if tracker.kind == "in" or (tracker.kind == "both" and positive) else "out"

    # Dated sums by counts-in month (the chart), and every sum by category line (the totals
    # and the breakdown; a year's sums hold no entry without a date).
    by_month: dict[date, list[Decimal]] = {}
    by_line: dict[tuple[uuid.UUID | None, Side], Decimal] = {}
    for s in sums:
        side = side_of(s.category_id, s.positive)
        signed = s.total if side == "in" else -s.total
        line = (s.category_id, side)
        by_line[line] = by_line.get(line, ZERO) + signed
        if s.dated:
            slot = by_month.setdefault(s.month, [ZERO, ZERO])
            slot[0 if side == "in" else 1] += signed
    total_in = sum((v for (_, side), v in by_line.items() if side == "in"), ZERO)
    total_out = sum((v for (_, side), v in by_line.items() if side == "out"), ZERO)
    other_by_line: dict[tuple[uuid.UUID | None, Side], int] = {}
    for (cid, positive), n in stats.other_currency_by.items():
        line = (cid, side_of(cid, positive))
        other_by_line[line] = other_by_line.get(line, 0) + n

    first, last = stats.first_month, stats.last_month
    if year is not None:
        granularity = "month"
        slots = _months(date(year, 1, 1), date(year, 12, 1))
    elif first is None or last is None:
        granularity, slots = "month", []
    elif len(_months(first, last)) <= MAX_MONTHLY_SLOTS:
        granularity, slots = "month", _months(first, last)
    else:
        granularity, slots = "year", [date(y, 1, 1) for y in range(first.year, last.year + 1)]
    sums_by_slot: dict[str, list[Decimal]] = {}
    for month, (m_in, m_out) in by_month.items():
        key = month.strftime("%Y-%m") if granularity == "month" else str(month.year)
        acc = sums_by_slot.setdefault(key, [ZERO, ZERO])
        acc[0] += m_in
        acc[1] += m_out
    series = []
    for d in slots:
        key = d.strftime("%Y-%m") if granularity == "month" else str(d.year)
        m_in, m_out = sums_by_slot.get(key, (ZERO, ZERO))
        series.append(FigureSlot(slot=key, money_in=m_in, money_out=m_out))

    def order(line: tuple[uuid.UUID | None, Side]) -> tuple[int, int, Decimal, str]:
        cid, side = line
        amount = by_line.get(line, ZERO)
        if cid is None:
            group = 3  # "No category" is the remainder, last in its side
        elif line not in by_line:
            group = 2  # only in other currencies
        else:
            group = 0 if amount > 0 else 1
        return (
            0 if side == "in" else 1,
            group,
            -amount,
            name_of.get(cid, "").casefold() if cid else "",
        )

    by_category = [
        CategoryFigure(
            category_id=cid,
            side=side,
            amount=by_line.get((cid, side), ZERO),
            other_currency=other_by_line.get((cid, side), 0),
        )
        for cid, side in sorted(by_line.keys() | other_by_line.keys(), key=order)
    ]

    out = TrackerFiguresOut(
        kind=tracker.kind,
        follow_by=tracker.follow_by,
        period=period,
        years=stats.years,
        first_month=first.strftime("%Y-%m") if first else None,
        granularity=granularity,
        series=series,
        pending_total=stats.pending_total,
        other_currency=stats.other_currency,
        undated=stats.undated,
        by_category=by_category,
    )
    if tracker.kind == "in":
        out.earned = total_in
    elif tracker.kind == "out":
        out.spent = total_out
    else:
        out.money_in, out.money_out, out.result = total_in, total_out, total_in - total_out
    return out
