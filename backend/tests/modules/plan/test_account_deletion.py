"""Deleting an account takes its plan role, checklist lines and closed-month rows with it."""

# `household` must be declared BEFORE `db` in every test signature in this package.
from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.household.models import Household
from finpanel.modules.plan import matching, service
from finpanel.modules.plan.models import (
    MonthClose,
    MonthCloseBalance,
    PlanAccount,
    PlanTransfer,
)
from tests.modules.plan.conftest import add_tx, balance, bank_account, ctx, manual_account, role

D = Decimal
SEP = date(2026, 9, 1)
OCT = date(2026, 10, 1)
TODAY = ctx(date(2026, 10, 3))


async def _setup(household: Household, db: AsyncSession) -> dict[str, object]:
    """Joint everyday; Saving (bank) 60%; Crypto (manual) 40%; October confirmed with
    Saving's line ticked by Joint's outgoing entry; September closed with both balances."""
    joint = await bank_account(household, db, name="Joint")
    saving = await bank_account(household, db, name="Saving", uid="u2")
    crypto = await manual_account(household, db, name="Crypto", amount="1000")
    await balance(db, joint, "1000")
    await role(db, household, joint, "everyday")
    await role(db, household, saving, "savings", share="60")
    await role(db, household, crypto, "investing", share="40", match_text="crypto x")
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None
    plan.confirmed_at = datetime(2026, 10, 3, 8, tzinfo=UTC)
    await db.flush()
    out = await add_tx(db, joint, "-600", date(2026, 10, 5), counterparty=None, remittance="TRF")
    into = await add_tx(db, saving, "600", date(2026, 10, 5), counterparty=None, remittance="TRF")
    await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    assert await matching.match_plan(db, household.id, plan, currency="EUR") == 1

    close = MonthClose(
        household_id=household.id,
        month=SEP,
        closed_at=datetime(2026, 10, 1, 9, tzinfo=UTC),
        spent=D("-1234.5600"),
        income=D("2000.0000"),
        net=D("765.4400"),
        currency="EUR",
    )
    db.add(close)
    await db.flush()
    for account, amount in ((joint, "900"), (crypto, "1000")):
        db.add(
            MonthCloseBalance(
                close_id=close.id,
                account_id=account.id,
                amount=D(amount),
                currency="EUR",
                as_of=datetime(2026, 9, 30, tzinfo=UTC),
            )
        )
    await db.flush()
    return {"joint": joint, "saving": saving, "crypto": crypto, "plan": plan, "out": out}


async def _lines(db: AsyncSession) -> dict[object, PlanTransfer]:
    rows = (
        await db.execute(select(PlanTransfer).execution_options(populate_existing=True))
    ).scalars()
    return {r.account_id: r for r in rows}


async def test_the_preview_counts_the_plan_rows_a_destination_takes_with_it(
    household: Household, db: AsyncSession
) -> None:
    s = await _setup(household, db)
    crypto = s["crypto"]
    found = await banking.account_deletion(db, crypto.id, household.id)  # type: ignore[attr-defined]
    counts = dict(found.items)
    assert counts["plan_role"] == 1
    assert counts["plan_checklist_lines"] == 1
    assert counts["closed_month_rows"] == 1
    # The everyday account has a role and a closed-month row, but no checklist line of its own.
    joint = s["joint"]
    counts = dict((await banking.account_deletion(db, joint.id, household.id)).items)  # type: ignore[attr-defined]
    assert (counts["plan_role"], counts["plan_checklist_lines"]) == (1, 0)
    assert counts["closed_month_rows"] == 1


async def test_deleting_a_destination_removes_its_role_line_and_closed_month_row(
    household: Household, db: AsyncSession
) -> None:
    s = await _setup(household, db)
    crypto, saving, joint, out = s["crypto"], s["saving"], s["joint"], s["out"]
    await banking.delete_account(
        db,
        household.id,
        crypto.id,  # type: ignore[attr-defined]
        household.id,
        confirm_name="crypto",
    )
    roles = {r.account_id for r in (await db.execute(select(PlanAccount))).scalars()}
    assert roles == {joint.id, saving.id}  # type: ignore[attr-defined]
    lines = await _lines(db)
    assert set(lines) == {saving.id}  # type: ignore[attr-defined]
    # Another destination's line, ticked by an entry on another account, is untouched.
    line = lines[saving.id]  # type: ignore[attr-defined]
    assert (line.state, line.transaction_id) == ("matched", out.id)  # type: ignore[attr-defined]
    left = (await db.execute(select(MonthCloseBalance))).scalars().all()
    assert [b.account_id for b in left] == [joint.id]  # type: ignore[attr-defined]
    # The closed month keeps the figures it was closed with.
    close = (
        await db.execute(select(MonthClose).execution_options(populate_existing=True))
    ).scalar_one()
    assert (close.spent, close.income, close.net) == (
        D("-1234.5600"),
        D("2000.0000"),
        D("765.4400"),
    )


async def test_deleting_the_account_holding_a_ticked_entry_keeps_the_line_to_do_again(
    household: Household, db: AsyncSession
) -> None:
    s = await _setup(household, db)
    joint, saving, plan = s["joint"], s["saving"], s["plan"]
    await banking.delete_account(
        db,
        household.id,
        joint.id,  # type: ignore[attr-defined]
        household.id,
        confirm_name="Joint",
    )
    lines = await _lines(db)
    # Saving's line is Saving's, not Joint's: it stays, only its entry is gone.
    assert saving.id in lines  # type: ignore[attr-defined]
    assert lines[saving.id].transaction_id is None  # type: ignore[attr-defined]
    await matching.match_plan(db, household.id, plan, currency="EUR")  # type: ignore[arg-type]
    assert (await _lines(db))[saving.id].state == "todo"  # type: ignore[attr-defined]
