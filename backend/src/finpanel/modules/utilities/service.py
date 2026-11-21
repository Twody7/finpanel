"""The utilities page's year: consumption, what was paid, price per unit and comparisons."""

from __future__ import annotations

import uuid
from datetime import date
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import summary
from finpanel.modules.household import service as household_service
from finpanel.modules.utilities import figures
from finpanel.modules.utilities.errors import Unprocessable
from finpanel.modules.utilities.figures import ZERO, Changes, add_months
from finpanel.modules.utilities.models import UtilityMonth
from finpanel.modules.utilities.schemas import (
    UtilitiesOut,
    UtilityChangeOut,
    UtilityChangesOut,
    UtilityMonthOut,
    UtilityOut,
)

_PAID_SOURCE = {"imported": "expenses_imported", "live": "expenses_live"}


def _key(month: date) -> str:
    return f"{month.year}-{month.month:02d}"


def _changes_out(c: Changes | None) -> UtilityChangesOut | None:
    if c is None:
        return None
    return UtilityChangesOut(
        last_month=UtilityChangeOut(base=c.last_month.base, pct=c.last_month.pct),
        last_year=UtilityChangeOut(base=c.last_year.base, pct=c.last_year.pct),
        average=UtilityChangeOut(base=c.average.base, pct=c.average.pct),
        average_months=c.average_months,
    )


def _total_and_average(values: list[Decimal]) -> tuple[Decimal | None, Decimal | None]:
    if not values:
        return None, None
    total = sum(values, ZERO)
    return total, (total / len(values)).quantize(figures.PER_UNIT_Q, rounding=ROUND_HALF_UP)


async def year(
    session: AsyncSession, household_id: uuid.UUID, year: int, *, today: date
) -> UtilitiesOut:
    currency = (await household_service.require_household(session)).base_currency
    listed = [
        c for c in await categories.list_categories(session) if c.is_utility and c.kind == "expense"
    ]
    ids = [c.id for c in listed]
    first = date(year - 1, 1, 1)
    current = date(today.year, today.month, 1)
    money = await summary.category_months(session, household_id, first, date(year, 12, 31))
    rows: dict[tuple[uuid.UUID, date], UtilityMonth] = {}
    earliest_row: date | None = None
    if ids:
        for r in (
            await session.execute(
                select(UtilityMonth).where(
                    UtilityMonth.household_id == household_id,
                    UtilityMonth.category_id.in_(ids),
                    UtilityMonth.month.between(first, date(year, 12, 31)),
                )
            )
        ).scalars():
            rows[(r.category_id, r.month)] = r
        earliest_row = (
            await session.execute(
                select(func.min(UtilityMonth.month)).where(
                    UtilityMonth.household_id == household_id, UtilityMonth.category_id.in_(ids)
                )
            )
        ).scalar_one()
    earliest = [
        m for m in (earliest_row, await summary.first_month_for(session, household_id, ids)) if m
    ]
    start_year = min(m.year for m in earliest) if earliest else today.year
    years = list(range(min(start_year, today.year), today.year + 1))

    out: list[UtilityOut] = []
    for cat in listed:
        consumption: dict[date, Decimal] = {}
        per_unit: dict[date, Decimal] = {}
        shown: dict[date, UtilityMonthOut] = {}
        for n in range(24):
            month = add_months(first, n)
            if month > current:
                break
            row = rows.get((cat.id, month))
            cons = row.consumption if row else None
            mm = money[month]
            paid: Decimal | None = None
            source: str | None = None
            if mm.source == "empty":
                if row and row.sheet_paid is not None and row.sheet_paid_currency == currency:
                    paid, source = row.sheet_paid, "sheet"
            else:
                total = mm.totals.get(cat.id)
                if total:
                    paid, source = -total, _PAID_SOURCE[mm.source]
            pu = figures.per_unit(paid, cons)
            if cons is not None:
                consumption[month] = cons
            if pu is not None:
                per_unit[month] = pu
            shown[month] = UtilityMonthOut(
                month=_key(month),
                consumption=cons,
                consumption_source=row.consumption_source if row and cons is not None else None,
                paid=paid,
                paid_source=source,
                per_unit=pu,
                consumption_changes=None,
                per_unit_changes=None,
            )
        months: list[UtilityMonthOut] = []
        for n in range(12):
            month = date(year, n + 1, 1)
            m = shown.get(month) or UtilityMonthOut(
                month=_key(month),
                consumption=None,
                consumption_source=None,
                paid=None,
                paid_source=None,
                per_unit=None,
                consumption_changes=None,
                per_unit_changes=None,
            )
            m.consumption_changes = _changes_out(figures.changes(consumption, month))
            m.per_unit_changes = _changes_out(figures.changes(per_unit, month))
            months.append(m)
        cons_values = [m.consumption for m in months if m.consumption is not None]
        paid_values = [m.paid for m in months if m.paid is not None]
        both = [
            m
            for m in months
            if m.paid is not None and m.consumption is not None and m.paid > 0 and m.consumption > 0
        ]
        total_c, avg_c = _total_and_average(cons_values)
        total_p, avg_p = _total_and_average(paid_values)
        avg_pu = figures.per_unit(
            sum((m.paid for m in both if m.paid is not None), ZERO),
            sum((m.consumption for m in both if m.consumption is not None), ZERO),
        )
        out.append(
            UtilityOut(
                category_id=cat.id,
                name=cat.name,
                emoji=cat.emoji,
                unit=cat.unit,
                months=months,
                total_consumption=total_c,
                average_consumption=avg_c,
                total_paid=total_p,
                average_paid=avg_p,
                average_per_unit=avg_pu,
            )
        )
    return UtilitiesOut(
        currency=currency,
        year=year,
        years=years,
        current_month=_key(current),
        utilities=out,
    )


async def set_reading(
    session: AsyncSession,
    household_id: uuid.UUID,
    category_id: uuid.UUID,
    month: date,
    consumption: Decimal | None,
    *,
    today: date,
) -> None:
    """Type (or, with None, clear) one month's consumption of one utility."""
    cat = await categories.get_for_household(session, household_id, category_id)
    if cat.archived_at is not None:
        raise Conflict("This category is archived")
    if cat.kind != "expense" or not cat.is_utility:
        raise Conflict("This category is not a utility")
    if not cat.unit:
        raise Conflict("Give this utility a unit first")
    if month > date(today.year, today.month, 1):
        raise Unprocessable("A month that has not started has no consumption yet")
    key = (UtilityMonth.household_id == household_id, UtilityMonth.category_id == category_id)
    if consumption is not None:
        stmt = insert(UtilityMonth).values(
            household_id=household_id,
            category_id=category_id,
            month=month,
            consumption=consumption,
            consumption_source="typed",
        )
        await session.execute(
            stmt.on_conflict_do_update(
                constraint="utility_month_uq",
                set_={"consumption": consumption, "consumption_source": "typed"},
            )
        )
        return
    row = (
        await session.execute(select(UtilityMonth).where(*key, UtilityMonth.month == month))
    ).scalar_one_or_none()
    if row is None:
        return
    if row.sheet_paid is None:
        await session.execute(delete(UtilityMonth).where(UtilityMonth.id == row.id))
    else:
        row.consumption = None
        row.consumption_source = None
