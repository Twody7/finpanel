# `household` must be declared BEFORE `db` in every test signature in this package (see
# tests/modules/expenses/conftest.py for why).
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.household.models import Household
from finpanel.modules.plan.models import MonthlyPlan, PlanAccount, PlanLine, PlanTransfer
from tests.modules.expenses.conftest import add_tx, bank_account


async def _bad(db: AsyncSession, row: object) -> None:
    with pytest.raises(IntegrityError):
        async with db.begin_nested():
            db.add(row)
            await db.flush()


async def test_a_role_carries_only_its_own_fields(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    db.add(
        PlanAccount(
            household_id=household.id, account_id=a.id, role="everyday", buffer=Decimal("100")
        )
    )
    await db.flush()
    b = await bank_account(household, db, uid="u2")
    c = await bank_account(household, db, uid="u3")
    # everyday without a buffer; a destination without a share; everyday with match text
    await _bad(db, PlanAccount(household_id=household.id, account_id=b.id, role="everyday"))
    await _bad(db, PlanAccount(household_id=household.id, account_id=b.id, role="savings"))
    await _bad(
        db,
        PlanAccount(
            household_id=household.id,
            account_id=b.id,
            role="everyday",
            buffer=Decimal("0"),
            match_text="x",
        ),
    )
    await _bad(
        db,
        PlanAccount(
            household_id=household.id, account_id=c.id, role="savings", share=Decimal("100.01")
        ),
    )
    await _bad(
        db,
        PlanAccount(
            household_id=household.id, account_id=a.id, role="savings", share=Decimal("10")
        ),
    )  # one role per account


async def test_plan_rows_are_month_first_days_and_one_per_month(
    household: Household, db: AsyncSession
) -> None:
    db.add(MonthlyPlan(household_id=household.id, month=date(2026, 10, 1)))
    await db.flush()
    await _bad(db, MonthlyPlan(household_id=household.id, month=date(2026, 10, 1)))
    await _bad(db, MonthlyPlan(household_id=household.id, month=date(2026, 11, 2)))


async def test_lines_and_transfers_hold_their_shape(household: Household, db: AsyncSession) -> None:
    plan = MonthlyPlan(household_id=household.id, month=date(2026, 10, 1))
    db.add(plan)
    await db.flush()
    db.add(PlanLine(plan_id=plan.id, kind="one_off", label="Wedding gift", amount=Decimal("150")))
    await db.flush()
    await _bad(db, PlanLine(plan_id=plan.id, kind="one_off", label="No amount"))
    await _bad(db, PlanLine(plan_id=plan.id, kind="bill"))  # a bill line needs its rule
    a = await bank_account(household, db)
    t = await add_tx(db, a, "-10.00", date(2026, 10, 2))
    await _bad(
        db,
        PlanTransfer(
            plan_id=plan.id,
            account_id=a.id,
            share=Decimal("50"),
            amount=Decimal("10"),
            state="todo",
            transaction_id=t.id,
        ),
    )


async def test_the_triage_source_check_takes_plan(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(
        db,
        a,
        "-10.00",
        date(2026, 10, 2),
        classification="transfer",
        triage_source="plan",
        counterparty_iban="PT50000201231234567890154",
    )
    assert row.counterparty_iban == "PT50000201231234567890154"
