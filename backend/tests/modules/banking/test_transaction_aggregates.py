from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category

SEPT = (date(2026, 9, 1), date(2026, 9, 30))


async def test_category_totals_sum_booked_categorised_rows_exactly(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    sort = dict(classification="categorised", category_id=food, triage_source="manual")
    await add_tx(db, a, "-0.10", date(2026, 9, 1), **sort)
    await add_tx(db, a, "-0.20", date(2026, 9, 2), **sort)
    await add_tx(db, a, "5.00", date(2026, 9, 3), **sort)  # a refund nets against Food
    await add_tx(db, a, "-9.00", date(2026, 9, 3), currency="USD", **sort)
    await add_tx(db, a, "-9.00", date(2026, 10, 1), **sort)
    totals = await tx.category_totals(db, household.id, *SEPT, "EUR")
    assert totals == [tx.CategoryTotal(date(2026, 9, 1), food, Decimal("4.7000"))]


async def test_month_stats(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    await add_tx(db, a, "-10.00", date(2026, 9, 1))
    await add_tx(db, a, "3.00", date(2026, 9, 1))
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 2),
        classification="categorised",
        category_id=food,
        triage_source="manual",
    )
    await add_tx(
        db,
        a,
        "-2.00",
        date(2026, 9, 2),
        classification="categorised",
        category_id=food,
        triage_source="manual",
        currency="USD",
    )
    await add_tx(db, a, "-84.20", date(2026, 9, 29), status="pending")
    stats = await tx.month_stats(db, household.id, *SEPT, "EUR")
    assert stats == tx.MonthStats(
        booked=4,
        sorted=2,
        unsorted=2,
        unsorted_out_total=Decimal("10.0000"),
        pending_count=1,
        pending_total=Decimal("-84.2000"),
        other_currency=1,
    )


async def test_sorted_counts_by_month_and_rule_usage(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rule = CategorisationRule(household_id=household.id, pattern="x", action="exclude")
    db.add(rule)
    await db.flush()
    by_rule = dict(classification="excluded", triage_source="rule", rule_id=rule.id)
    await add_tx(db, a, "-1.00", date(2026, 1, 5), **by_rule)
    await add_tx(db, a, "-1.00", date(2026, 3, 9), **by_rule)
    await add_tx(db, a, "-1.00", date(2026, 3, 9))
    assert await tx.sorted_counts_by_month(db, household.id, 2026) == {1: 1, 3: 1}
    await add_tx(db, a, "-1.00", date(2025, 12, 30), **by_rule)
    await add_tx(db, a, "-1.00", date(2027, 1, 2), **by_rule)
    hidden = await bank_account(household, db, name="Saving", uid="uid-2")
    hidden.in_expenses = False
    await add_tx(db, hidden, "-1.00", date(2026, 6, 1), **by_rule)
    # One calendar year by effective date, Expenses accounts only.
    assert await tx.rule_usage(db, household.id, 2026) == {rule.id: (2, date(2026, 3, 9))}
    assert await tx.rule_usage(db, household.id, 2025) == {rule.id: (1, date(2025, 12, 30))}


async def test_aggregates_use_the_counts_in_month(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    power = await category(db, household, "Electricity")
    sort = dict(classification="categorised", category_id=power, triage_source="manual")
    # Booked in July, counts in May.
    await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        counts_in_month=date(2026, 5, 1),
        counts_in_source="manual",
        **sort,
    )
    await add_tx(db, a, "-10.00", date(2026, 7, 2), **sort)
    may = await tx.category_totals(db, household.id, date(2026, 5, 1), date(2026, 5, 31), "EUR")
    july = await tx.category_totals(db, household.id, date(2026, 7, 1), date(2026, 7, 31), "EUR")
    assert may == [tx.CategoryTotal(date(2026, 5, 1), power, Decimal("-62.0000"))]
    assert july == [tx.CategoryTotal(date(2026, 7, 1), power, Decimal("-10.0000"))]
    stats = await tx.month_stats(db, household.id, date(2026, 7, 1), date(2026, 7, 31), "EUR")
    assert (stats.booked, stats.sorted) == (1, 1)
    assert (await tx.sorted_counts_by_month(db, household.id, 2026)) == {5: 1, 7: 1}


async def test_transaction_counts_follow_the_booked_month_the_import_deletes(
    household: Household, db: AsyncSession
) -> None:
    # The import wizard warns with these counts, and `delete_in_months` deletes by booked
    # month: a row booked in May that counts in March is May's to delete, not March's.
    a = await bank_account(household, db)
    await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 5, 12),
        counts_in_month=date(2026, 3, 1),
        counts_in_source="manual",
    )
    await add_tx(db, a, "-10.00", date(2026, 7, 2))
    assert (await tx.transaction_counts_by_month(db, household.id, 2026)) == {5: 1, 7: 1}
    assert await tx.delete_in_months(db, household.id, [date(2026, 3, 1)]) == 0
    assert await tx.delete_in_months(db, household.id, [date(2026, 5, 1)]) == 1


@pytest.mark.parametrize("with_expenses_filter", [False, True])
async def test_reporting_month_expression_is_served_by_its_index(
    household: Household, db: AsyncSession, with_expenses_filter: bool
) -> None:
    a = await bank_account(household, db)
    await add_tx(db, a, "-1.00", date(2026, 5, 3))
    await db.execute(text("SET LOCAL enable_seqscan = off"))
    stmt = select(tx.T.id).where(
        tx.T.household_id == household.id, tx.REPORTING_MONTH == date(2026, 5, 1)
    )
    if with_expenses_filter:
        stmt = stmt.where(tx.shown_in_expenses(household.id))
    compiled = stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True})
    plan = "\n".join(r[0] for r in (await db.execute(text("EXPLAIN " + str(compiled)))).all())
    assert "bank_transaction_reporting_month_ix" in plan, plan


async def test_totals_and_stats_leave_out_accounts_hidden_from_expenses(
    household: Household, db: AsyncSession
) -> None:
    shown = await bank_account(household, db)
    hidden = await bank_account(household, db, name="Savings", uid="u2")
    hidden.in_expenses = False
    food = await category(db, household, "Food")
    sort = dict(classification="categorised", category_id=food, triage_source="manual")
    await add_tx(db, shown, "-4.00", date(2026, 9, 1), **sort)
    await add_tx(db, hidden, "-9.00", date(2026, 9, 2), **sort)
    await add_tx(db, hidden, "-1.00", date(2026, 9, 3))
    assert await tx.category_totals(db, household.id, *SEPT, "EUR") == [
        tx.CategoryTotal(date(2026, 9, 1), food, Decimal("-4.0000"))
    ]
    stats = await tx.month_stats(db, household.id, *SEPT, "EUR")
    assert (stats.booked, stats.sorted, stats.unsorted) == (1, 1, 0)
    assert await tx.sorted_counts_by_month(db, household.id, 2026) == {9: 1}
