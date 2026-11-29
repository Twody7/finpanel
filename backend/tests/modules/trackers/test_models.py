from __future__ import annotations

import uuid

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker


async def _tracker(household: Household, db: AsyncSession, **over: object) -> Tracker:
    values: dict[str, object] = {
        "household_id": household.id,
        "name": "Pottery stall",
        "kind": "both",
    }
    values.update(over)
    tracker = Tracker(**values)
    db.add(tracker)
    await db.flush()
    return tracker


def _category(household: Household, name: str, tracker_id: uuid.UUID | None) -> Category:
    return Category(
        household_id=household.id, name=name, emoji="x", kind="expense", tracker_id=tracker_id
    )


async def test_category_names_unique_per_tracker(household: Household, db: AsyncSession) -> None:
    tracker = await _tracker(household, db)
    db.add(_category(household, "Materials", None))
    db.add(_category(household, "Materials", tracker.id))
    await db.flush()

    db.add(_category(household, "materials", tracker.id))
    with pytest.raises(IntegrityError):
        await db.flush()
    await db.rollback()


async def test_household_category_names_still_unique(
    household: Household, db: AsyncSession
) -> None:
    db.add(_category(household, "Materials", None))
    await db.flush()
    db.add(_category(household, "materials", None))
    with pytest.raises(IntegrityError):
        await db.flush()
    await db.rollback()


async def test_tracker_side_checks(household: Household, db: AsyncSession) -> None:
    cat = _category(household, "Sales", None)
    db.add(cat)
    await db.flush()
    with pytest.raises(IntegrityError):
        await _tracker(household, db, kind="in", spending_counted_in=cat.id)
    await db.rollback()


async def test_income_side_check_and_kind_check(household: Household, db: AsyncSession) -> None:
    cat = _category(household, "Sales", None)
    db.add(cat)
    await db.flush()
    with pytest.raises(IntegrityError):
        await _tracker(household, db, kind="out", income_counted_in=cat.id)
    await db.rollback()
    with pytest.raises(IntegrityError):
        await _tracker(household, db, kind="bad")
    await db.rollback()


async def test_tracker_names_unique_per_household(household: Household, db: AsyncSession) -> None:
    await _tracker(household, db)
    with pytest.raises(IntegrityError):
        await _tracker(household, db, name="pottery STALL")
    await db.rollback()
