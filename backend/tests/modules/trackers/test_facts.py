from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import EMPTY_FACTS, tracker_facts
from finpanel.modules.banking.models import Account
from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.trackers import descriptors
from finpanel.modules.trackers.models import Tracker


def _category(
    household: Household, name: str, kind: str, tracker_id: uuid.UUID | None = None
) -> Category:
    return Category(
        household_id=household.id, name=name, emoji="x", kind=kind, tracker_id=tracker_id
    )


def _account(household: Household, name: str, tracker_id: uuid.UUID | None = None) -> Account:
    return Account(
        household_id=household.id,
        kind="manual",
        display_name=name,
        currency="EUR",
        tracker_id=tracker_id,
    )


async def test_facts_empty_without_trackers(household: Household, db: AsyncSession) -> None:
    descriptors.register()
    facts = await tracker_facts.get(db, household.id)
    assert facts == EMPTY_FACTS
    assert facts.empty
    assert facts.allows(uuid.uuid4(), uuid.uuid4())


async def test_facts_rollup_and_own(household: Household, db: AsyncSession) -> None:
    descriptors.register()
    side_income = _category(household, "Side income", "income")
    db.add(side_income)
    await db.flush()
    tracker = Tracker(
        household_id=household.id,
        name="Pottery stall",
        kind="both",
        income_counted_in=side_income.id,
    )
    db.add(tracker)
    await db.flush()
    sales = _category(household, "Sales", "income", tracker.id)
    materials = _category(household, "Materials", "expense", tracker.id)
    own = _account(household, "Pottery account", tracker.id)
    db.add_all([sales, materials, own])
    await db.flush()

    facts = await tracker_facts.get(db, household.id)

    assert not facts.empty
    assert facts.category_tracker == {sales.id: tracker.id, materials.id: tracker.id}
    assert facts.account_tracker == {own.id: tracker.id}
    assert facts.rollup == {sales.id: side_income.id}
    assert facts.uncounted == frozenset({materials.id})
    assert facts.own_counted[own.id].positive_to == side_income.id
    assert facts.own_counted[own.id].negative_to is None
    assert facts.kinds == {tracker.id: "both"}


async def test_allows(household: Household, db: AsyncSession) -> None:
    descriptors.register()
    pottery = Tracker(household_id=household.id, name="Pottery stall", kind="both")
    cabin = Tracker(household_id=household.id, name="Cabin build", kind="out")
    db.add_all([pottery, cabin])
    await db.flush()
    plain = _category(household, "Groceries", "expense")
    mine = _category(household, "Materials", "expense", pottery.id)
    theirs = _category(household, "Timber", "expense", cabin.id)
    own = _account(household, "Pottery account", pottery.id)
    shared = _account(household, "Joint account")
    db.add_all([plain, mine, theirs, own, shared])
    await db.flush()

    facts = await tracker_facts.get(db, household.id)

    assert not facts.allows(plain.id, own.id)
    assert facts.allows(mine.id, own.id)
    assert not facts.allows(theirs.id, own.id)
    for category in (plain, mine, theirs):
        assert facts.allows(category.id, shared.id)


async def test_totals_and_tracker_of(household: Household, db: AsyncSession) -> None:
    descriptors.register()
    by_time = Tracker(household_id=household.id, name="Pottery stall", kind="both")
    by_total = Tracker(household_id=household.id, name="Cabin build", kind="out", sort_order=1)
    archived = Tracker(
        household_id=household.id,
        name="Old shed",
        kind="out",
        sort_order=2,
        follow_by="total",
        archived_at=datetime(2026, 9, 1, tzinfo=UTC),
    )
    by_total.follow_by = "total"
    db.add_all([by_time, by_total, archived])
    await db.flush()
    plain = _category(household, "Groceries", "expense")
    timber = _category(household, "Timber", "expense", by_total.id)
    own = _account(household, "Pottery account", by_time.id)
    shared = _account(household, "Joint account")
    db.add_all([plain, timber, own, shared])
    await db.flush()

    facts = await tracker_facts.get(db, household.id)

    assert facts.totals == frozenset({by_total.id, archived.id})
    assert facts.tracker_of(own.id, None) == by_time.id
    assert facts.tracker_of(shared.id, timber.id) == by_total.id
    assert facts.tracker_of(shared.id, plain.id) is None
    assert facts.tracker_of(shared.id, None) is None
