from __future__ import annotations

import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from fastapi import FastAPI
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking.models import AccountBalance
from finpanel.modules.household.models import Household
from finpanel.modules.investments import valuation
from finpanel.modules.investments.models import InvestmentMonthClose, ValuationSnapshot
from finpanel.modules.plan import closing, service
from finpanel.modules.plan.models import MonthCloseBalance, MonthCloseCategory
from tests.modules.plan.conftest import add_tx, bank_account, category, ctx, role

D = Decimal
SEP = date(2026, 9, 1)
OCT_3 = ctx(date(2026, 10, 3))


async def _snapshot(db: AsyncSession, account_id: object, amount: str, at: datetime) -> None:
    db.add(
        AccountBalance(
            account_id=account_id,
            amount=D(amount),
            currency="EUR",
            balance_type="CLBD",
            reference_date=None,
            source="provider",
            captured_at=at,
        )
    )
    await db.flush()


async def test_a_month_closes_from_the_first_day_of_the_next(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    food = await category(db, household, "Food")
    await add_tx(
        db,
        joint,
        "-40",
        date(2026, 9, 12),
        classification="categorised",
        category_id=food,
        triage_source="manual",
    )
    await add_tx(db, joint, "-9", date(2026, 9, 14))  # still to categorise
    await _snapshot(db, joint.id, "800", datetime(2026, 9, 20, tzinfo=UTC))
    await _snapshot(db, joint.id, "500", datetime(2026, 10, 2, tzinfo=UTC))
    with pytest.raises(Conflict):
        await closing.close_month(
            db, household.id, household.id, SEP, ctx(date(2026, 9, 30)), again=False
        )
    view = await service.get_plan(db, household.id, SEP, OCT_3)
    assert view.close.closable and view.close.open_unsorted == 1
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=False)
    row = await closing.close_row(db, household.id, SEP)
    assert row is not None and row.plan_id is None  # never planned, still closable
    assert (row.spent, row.income, row.net) == (D("40"), D("0"), D("-40"))
    (b,) = (await db.execute(select(MonthCloseBalance))).scalars().all()
    assert b.amount == D("800")  # the balance as of 30 September, not today's
    (c,) = (await db.execute(select(MonthCloseCategory))).scalars().all()
    assert (c.category_id, c.amount) == (food, D("-40"))
    view = await service.get_plan(db, household.id, SEP, OCT_3)
    assert view.status == "closed" and not view.plannable and view.close.changes == []
    assert await service.previous_open(db, household.id, date(2026, 10, 1), OCT_3.today) is None
    with pytest.raises(Conflict):
        await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=False)


async def test_changed_since_closing_until_re_closed(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    health = await category(db, household, "Health")
    with pytest.raises(Conflict):  # nothing to re-close yet
        await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=True)
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=False)
    # A late entry, booked in October, that a person says counts in September.
    await add_tx(
        db,
        joint,
        "-38",
        date(2026, 10, 2),
        classification="categorised",
        category_id=health,
        triage_source="manual",
        counts_in_month=SEP,
        counts_in_source="manual",
    )
    view = await service.get_plan(db, household.id, SEP, OCT_3)
    assert view.close.changed
    (change,) = view.close.changes
    assert (change.category_id, change.before, change.after, change.delta) == (
        health,
        D("0"),
        D("-38"),
        D("-38"),
    )
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=True)
    view = await service.get_plan(db, household.id, SEP, OCT_3)
    assert not view.close.changed and view.close.spent == D("38")


async def test_a_planned_month_keeps_its_plan_in_the_snapshot_and_december_closes_in_january(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    await role(db, household, joint, "everyday")
    dec = date(2026, 12, 1)
    await service.start_anyway(db, household.id, household.id, dec, ctx(date(2026, 12, 2)))
    with pytest.raises(Conflict):
        await closing.close_month(
            db, household.id, household.id, dec, ctx(date(2026, 12, 31)), again=False
        )
    await closing.close_month(
        db, household.id, household.id, dec, ctx(date(2027, 1, 1)), again=False
    )
    row = await closing.close_row(db, household.id, dec)
    plan = await service.plan_row(db, household.id, dec)
    assert row is not None and plan is not None and row.plan_id == plan.id


async def _september_snapshot(db: AsyncSession, household: Household, value: str) -> None:
    db.add(
        ValuationSnapshot(
            household_id=household.id,
            owner_child_id=None,
            day=date(2026, 9, 30),
            value=D(value),
            currency="EUR",
            added=D("0"),
            by_kind={},
            missing=0,
        )
    )
    await db.flush()


async def _frozen(db: AsyncSession) -> InvestmentMonthClose:
    return (
        await db.execute(select(InvestmentMonthClose).execution_options(populate_existing=True))
    ).scalar_one()


async def test_closing_a_month_freezes_its_investments_value(
    household: Household, db: AsyncSession
) -> None:
    await _september_snapshot(db, household, "100")
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=False)
    frozen = await _frozen(db)
    assert (frozen.month, frozen.value, frozen.currency) == (SEP, D("100"), "EUR")


async def test_reclosing_updates_the_frozen_value(household: Household, db: AsyncSession) -> None:
    await _september_snapshot(db, household, "100")
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=False)
    await db.execute(update(ValuationSnapshot).values(value=D("120")))
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=True)
    assert (await _frozen(db)).value == D("120")


async def test_closing_with_nothing_invested_freezes_zero(
    household: Household, db: AsyncSession
) -> None:
    await closing.close_month(db, household.id, household.id, SEP, OCT_3, again=False)
    assert (await _frozen(db)).value == D("0")


async def test_a_close_waits_for_a_recompute_in_flight(app: FastAPI, household: Household) -> None:
    factory = app.state.session_factory
    async with factory() as seed:  # a snapshot already stands: only the read could race
        await _september_snapshot(seed, household, "100")
        await seed.commit()
    async with factory() as recompute, factory() as closer:
        await valuation._lock(recompute)  # a recompute holds the snapshots' lock
        task = asyncio.create_task(valuation.freeze_month(closer, household.id, SEP))
        await asyncio.sleep(0.5)
        assert not task.done()  # it has not read the pre-recompute figure
        await recompute.rollback()  # the recompute ends
        await asyncio.wait_for(task, 10)
        await closer.rollback()
