from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.categories import service as categories
from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.utilities.models import UtilityMonth


async def _category(household: Household, db: AsyncSession) -> Category:
    cat = Category(
        household_id=household.id, name="Power", emoji="x", kind="expense", is_utility=True
    )
    db.add(cat)
    await db.flush()
    return cat


def _row(household: Household, cat: Category, **over: Any) -> UtilityMonth:
    values: dict[str, Any] = {
        "household_id": household.id,
        "category_id": cat.id,
        "month": date(2026, 1, 1),
        "consumption": Decimal("120.5"),
        "consumption_source": "typed",
    }
    values.update(over)
    return UtilityMonth(**values)


async def test_unique_per_category_and_month(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat))
    await db.flush()
    db.add(_row(household, cat, consumption=Decimal("1")))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_row_needs_consumption_or_sheet_paid(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat, consumption=None, consumption_source=None))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_sheet_paid_alone_is_a_row(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(
        _row(
            household,
            cat,
            consumption=None,
            consumption_source=None,
            sheet_paid=Decimal("40"),
            sheet_paid_currency="EUR",
        )
    )
    await db.flush()


async def test_sheet_paid_needs_its_currency(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat, sheet_paid=Decimal("40")))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_negative_consumption_refused(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat, consumption=Decimal("-1")))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_month_must_be_first_day(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat, month=date(2026, 1, 15)))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_source_required_with_consumption(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat, consumption_source=None))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_source_must_be_typed_or_import(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat, consumption_source="guess"))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_category_with_rows_cannot_be_deleted(household: Household, db: AsyncSession) -> None:
    cat = await _category(household, db)
    db.add(_row(household, cat))
    await db.flush()
    with pytest.raises(Conflict, match="utility readings or a tracker's counting; archive it instead"):
        await categories.delete_category(db, household.id, cat.id)
