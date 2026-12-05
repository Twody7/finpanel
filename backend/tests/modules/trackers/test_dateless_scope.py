"""Dated queries outside Expenses' scope skip an entry whose day nobody knows."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import sync
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.expenses import descriptors as expenses_descriptors
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category

DAY = date(2026, 9, 15)
MONTH = date(2026, 9, 1)


async def _dateless(db: AsyncSession, account, amount: str = "-20.00", **fields):  # type: ignore[no-untyped-def]
    return await add_tx(db, account, amount, DAY, source="manual", date_known=False, **fields)


async def test_plan_checklist_never_matches_dateless(
    household: Household, db: AsyncSession
) -> None:
    acc = await bank_account(household, db)
    dated = await add_tx(db, acc, "-20.00", DAY)
    ghost = await _dateless(db, acc)
    rows = await tx.outgoing_rows(db, household.id, [acc.id], DAY, DAY, "EUR")
    assert [r.id for r in rows] == [dated.id]
    assert ghost.id not in {r.id for r in rows}


async def test_transfer_pairing_skips_dateless(household: Household, db: AsyncSession) -> None:
    expenses_descriptors.register()
    a = await bank_account(household, db, name="A", uid="u-a")
    b = await bank_account(household, db, name="B", uid="u-b")
    dated = await add_tx(db, a, "-50.00", DAY)
    ghost = await add_tx(db, b, "50.00", DAY, source="manual", date_known=False)
    [dated_row] = await tx.rows_by_ids(db, household.id, [dated.id])
    [ghost_row] = await tx.rows_by_ids(db, household.id, [ghost.id])
    assert await tx.transfer_candidates(db, household.id, dated_row, days=3) == []
    assert await tx.transfer_candidates(db, household.id, ghost_row, days=3) == []

    await sync.run_hooks(db, household.id, b.id, [ghost.id])
    await db.refresh(ghost)
    assert ghost.transfer_peer_id is None
    assert ghost.classification is None
    # The automatic pairing itself refuses a dateless side.
    snaps = await tx.pair_transfer(db, household.id, dated.id, ghost.id, source="transfer_match")
    assert snaps == []


async def test_plan_estimates_skip_dateless(household: Household, db: AsyncSession) -> None:
    acc = await bank_account(household, db)
    groceries = await category(db, household, "Groceries")
    rule = CategorisationRule(household_id=household.id, pattern="grocer", action="categorise")
    db.add(rule)
    await db.flush()
    sorted_: dict[str, Any] = dict(
        classification="categorised",
        category_id=groceries,
        triage_source="rule",
        rule_id=rule.id,
    )
    await add_tx(db, acc, "-10.00", DAY, **sorted_)
    await _dateless(db, acc, "-99.00", **sorted_)
    for by in ("reporting", "booked"):
        totals = await tx.rule_month_totals(
            db,
            household.id,
            [rule.id],
            MONTH,
            MONTH,
            "EUR",
            by=by,
        )
        assert totals == {(rule.id, MONTH): -10}


async def test_import_month_keeps_dateless(household: Household, db: AsyncSession) -> None:
    acc = await bank_account(household, db)
    await add_tx(db, acc, "-10.00", DAY)
    ghost = await _dateless(db, acc)
    assert await tx.transaction_counts_by_month(db, household.id, 2026) == {9: 1}
    assert await tx.delete_in_months(db, household.id, [MONTH]) == 1
    left = (await db.execute(select(BankTransaction.id))).scalars().all()
    assert list(left) == [ghost.id]


async def test_rule_preview_window_skips_dateless(household: Household, db: AsyncSession) -> None:
    acc = await bank_account(household, db)
    dated = await add_tx(db, acc, "-10.00", DAY)
    await _dateless(db, acc)
    today = DAY
    rows = await tx.booked_rows(db, household.id, today - timedelta(days=365), today)
    assert [r.id for r in rows] == [dated.id]
