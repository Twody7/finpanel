from __future__ import annotations

import asyncio
from datetime import date
from decimal import Decimal

from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.modules.banking import service as banking
from finpanel.modules.household.models import Household
from finpanel.modules.investments.models import Holding, Instrument
from finpanel.modules.plan.models import MonthlyPlan
from tests.modules.plan.conftest import add_tx
from tests.modules.plan.test_matching import _confirmed, _match

D = Decimal


async def _balance(db: AsyncSession, household: Household, account: object) -> Decimal:
    rows = {r.account.id: r for r in await banking.list_accounts(db, household.id)}
    row = rows[account.id]  # type: ignore[attr-defined]
    assert row.balance is not None
    return row.balance.amount


async def _audits(db: AsyncSession) -> list[AuditLog]:
    return list(
        (await db.execute(select(AuditLog).where(AuditLog.action == "plan.balance_recorded")))
        .scalars()
        .all()
    )


async def test_a_matched_transfer_to_a_broker_adds_to_its_cash_once(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db, crypto_kind="broker_cash")
    await add_tx(db, s["joint"], "-402", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, s["plan"]) == 1
    assert await _match(db, household, s["plan"]) == 0
    line = s["crypto_line"]
    await db.refresh(line)
    assert line.balance_recorded_at is not None  # type: ignore[attr-defined]
    assert await _balance(db, household, s["crypto"]) == D("1402")
    (entry,) = await _audits(db)
    assert entry.actor_user_id is None


async def test_an_unticked_and_re_matched_line_is_not_added_twice(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db, crypto_kind="exchange_cash")
    await add_tx(db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    await _match(db, household, s["plan"])
    line = s["crypto_line"]
    line.state, line.transaction_id = "todo", None  # type: ignore[attr-defined]
    await db.flush()
    await _match(db, household, s["plan"])
    assert await _balance(db, household, s["crypto"]) == D("1400")


async def test_other_manual_accounts_keep_the_button(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)  # a manual account of kind "other"
    await add_tx(db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, s["plan"]) == 1
    line = s["crypto_line"]
    await db.refresh(line)
    assert line.balance_recorded_at is None  # type: ignore[attr-defined]
    assert await _balance(db, household, s["crypto"]) == D("1000")
    assert await _audits(db) == []


async def test_an_archived_broker_is_skipped_without_failing_the_match(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db, crypto_kind="broker_cash")
    await banking.archive_account(db, household.id, s["crypto"].id, household.id)  # type: ignore[attr-defined]
    await add_tx(db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, s["plan"]) == 1
    line = s["crypto_line"]
    await db.refresh(line)
    assert (line.state, line.balance_recorded_at) == ("matched", None)  # type: ignore[attr-defined]
    assert await _audits(db) == []


async def test_a_buy_saved_while_the_sync_adds_a_transfer_keeps_both_moves(
    app: FastAPI, household: Household
) -> None:
    """The automatic add locks the broker's account row as the ledger does, so neither move
    overwrites the other (M3)."""
    factory = app.state.session_factory
    async with factory() as setup:
        s = await _confirmed(household, setup, crypto_kind="broker_cash")
        await add_tx(
            setup, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R"
        )
        crypto_id = s["crypto"].id  # type: ignore[attr-defined]
        plan_id = s["plan"].id  # type: ignore[attr-defined]
        await setup.commit()
    async with factory() as buying, factory() as syncing:
        # A buy paid from the broker's cash, not yet committed.
        await banking.adjust_manual_balance(
            buying, household.id, crypto_id, household.id, D("-100"), reason="investments.buy"
        )
        plan = await syncing.get(MonthlyPlan, plan_id)
        late = asyncio.create_task(_match(syncing, household, plan))
        await asyncio.sleep(0.5)  # the sync waits on the buy's lock
        await buying.commit()
        assert await late == 1
        await syncing.commit()
    async with factory() as check:
        assert await _balance(check, household, s["crypto"]) == D("1300")


async def _holds(db: AsyncSession, household: Household, account: object, kind: str) -> None:
    instrument = Instrument(
        household_id=household.id,
        kind=kind,
        name=f"Example {kind}",
        symbol="EXC",
        exchange="CoinGecko" if kind == "crypto" else "AMS",
        currency="EUR",
        coingecko_id="example-coin" if kind == "crypto" else None,
    )
    db.add(instrument)
    await db.flush()
    db.add(Holding(account_id=account.id, instrument_id=instrument.id, source="manual"))  # type: ignore[attr-defined]
    await db.flush()


async def _matched_without_add(
    db: AsyncSession, household: Household, s: dict[str, object]
) -> None:
    await add_tx(db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, s["plan"]) == 1
    line = s["crypto_line"]
    await db.refresh(line)
    assert line.balance_recorded_at is None  # type: ignore[attr-defined]
    assert await _balance(db, household, s["crypto"]) == D("1000")
    assert await _audits(db) == []


async def test_an_other_manual_account_that_holds_investments_keeps_the_button(
    household: Household, db: AsyncSession
) -> None:
    """Ruling 41: only broker or exchange cash follows a transfer on its own, as only it
    follows a priced buy (Ruling 36). An "other" account used as a broker gets the button."""
    s = await _confirmed(household, db)  # a manual account of kind "other"
    await _holds(db, household, s["crypto"], "etf")
    await _matched_without_add(db, household, s)


async def test_a_wallet_holding_coins_is_not_auto_credited(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)  # a hardware wallet: a manual "other" account
    await _holds(db, household, s["crypto"], "crypto")
    await _matched_without_add(db, household, s)
