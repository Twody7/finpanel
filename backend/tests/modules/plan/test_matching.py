from __future__ import annotations

import asyncio
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.household.models import Household
from finpanel.modules.plan import matching, service
from finpanel.modules.plan.models import MonthlyPlan, PlanTransfer
from tests.modules.plan.conftest import (
    add_tx,
    balance,
    bank_account,
    category,
    ctx,
    manual_account,
    role,
)

D = Decimal
OCT = date(2026, 10, 1)
TODAY = ctx(date(2026, 10, 3))


async def _confirmed(
    household: Household,
    db: AsyncSession,
    *,
    crypto_text: str = "crypto x",
    extra_manual: bool = False,
    crypto_kind: str = "other",
) -> dict[str, object]:
    """Joint everyday at 1000; Saving (bank) 60% → 600; Crypto (manual) 40% → 400."""
    joint = await bank_account(household, db, name="Joint")
    saving = await bank_account(household, db, name="Saving", uid="u2")
    crypto = await manual_account(
        household, db, name="Crypto", amount="1000", manual_kind=crypto_kind
    )
    await balance(db, joint, "1000")
    await role(db, household, joint, "everyday")
    await role(db, household, saving, "savings", share="60")
    await role(db, household, crypto, "investing", share="40", match_text=crypto_text)
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None
    # Confirmed on 3 October whatever the wall clock says: the window starts there.
    plan.confirmed_at = datetime(2026, 10, 3, 8, tzinfo=UTC)
    await db.flush()
    lines = {t.account_id: t for t in await service.transfers_of(db, plan.id)}
    return {
        "joint": joint,
        "saving": saving,
        "crypto": crypto,
        "plan": plan,
        "saving_line": lines[saving.id],
        "crypto_line": lines[crypto.id],
    }


async def _match(db: AsyncSession, household: Household, plan: object) -> int:
    return await matching.match_plan(db, household.id, plan, currency="EUR")  # type: ignore[arg-type]


async def test_a_bank_destination_is_ticked_by_a_transfer_pair_within_five_euros(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    far = await add_tx(
        db, s["joint"], "-606", date(2026, 10, 4), counterparty=None, remittance="TRF"
    )
    far_in = await add_tx(
        db, s["saving"], "606", date(2026, 10, 4), counterparty=None, remittance="TRF"
    )
    await tx.pair_transfer(db, household.id, far.id, far_in.id, source="transfer_match")
    assert await _match(db, household, s["plan"]) == 0  # €6 off
    out = await add_tx(
        db, s["joint"], "-603", date(2026, 10, 5), counterparty=None, remittance="TRF"
    )
    into = await add_tx(
        db, s["saving"], "603", date(2026, 10, 5), counterparty=None, remittance="TRF"
    )
    await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    assert await _match(db, household, s["plan"]) == 1
    line = s["saving_line"]
    assert (line.state, line.transaction_id) == ("matched", out.id)  # type: ignore[attr-defined]
    assert await _match(db, household, s["plan"]) == 0  # nothing ticked twice


async def test_a_manual_destination_is_ticked_by_text_and_the_entry_sorted_as_a_transfer(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    fun = await category(db, household, "Fun")
    hand = await add_tx(
        db,
        s["joint"],
        "-400",
        date(2026, 10, 4),
        counterparty="Crypto X Ltd",
        remittance="TOP UP",
        classification="categorised",
        category_id=fun,
        triage_source="manual",
    )
    entry = await add_tx(
        db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X Ltd", remittance="TOP UP"
    )
    assert await _match(db, household, s["plan"]) == 1
    assert s["crypto_line"].transaction_id == entry.id  # type: ignore[attr-defined]
    await db.refresh(entry)
    assert (entry.classification, entry.triage_source) == ("transfer", "plan")
    await db.refresh(hand)
    assert hand.classification == "categorised"  # a person's choice is never taken


async def test_a_manual_destination_matches_on_the_counterparty_iban(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db, crypto_text="PT50 0002 0123 1234 5678 9015 4")
    entry = await add_tx(
        db,
        s["joint"],
        "-399",
        date(2026, 10, 6),
        counterparty=None,
        remittance="TRANSFER",
        counterparty_iban="PT50000201231234567890154",
    )
    assert await _match(db, household, s["plan"]) == 1
    assert s["crypto_line"].transaction_id == entry.id  # type: ignore[attr-defined]


async def test_only_entries_from_confirmation_to_the_end_of_next_month_count(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    for day in (date(2026, 10, 2), date(2026, 12, 1)):
        await add_tx(db, s["joint"], "-400", day, counterparty="Crypto X", remittance="R")
    assert await _match(db, household, s["plan"]) == 0
    await add_tx(
        db, s["joint"], "-400", date(2026, 11, 30), counterparty="Crypto X", remittance="R"
    )
    assert await _match(db, household, s["plan"]) == 1


async def test_a_december_plan_takes_entries_until_the_end_of_january(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    crypto = await manual_account(household, db, name="Crypto")
    await balance(db, joint, "400")
    await role(db, household, joint, "everyday")
    await role(db, household, crypto, "investing", share="100", match_text="crypto x")
    dec = date(2026, 12, 1)
    await service.confirm(
        db, household.id, household.id, dec, ctx(date(2026, 12, 2)), acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, dec)
    assert plan is not None
    plan.confirmed_at = datetime(2026, 12, 2, tzinfo=UTC)
    await db.flush()
    await add_tx(db, joint, "-400", date(2027, 2, 1), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, plan) == 0
    await add_tx(db, joint, "-400", date(2027, 1, 31), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, plan) == 1


async def test_an_entry_two_lines_could_take_goes_to_the_closest_and_a_tie_to_neither(
    household: Household, db: AsyncSession
) -> None:
    joint = await bank_account(household, db, name="Joint")
    a = await manual_account(household, db, name="Exchange A")
    b = await manual_account(household, db, name="Exchange B")
    await balance(db, joint, "600")
    await role(db, household, joint, "everyday")
    await role(db, household, a, "investing", share="50", match_text="exchange")
    await role(db, household, b, "investing", share="50", match_text="exchange")
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None
    plan.confirmed_at = datetime(2026, 10, 3, tzinfo=UTC)
    await db.flush()
    await add_tx(db, joint, "-300", date(2026, 10, 4), counterparty="Exchange", remittance="R")
    assert await _match(db, household, plan) == 0  # 300 fits both lines equally
    lines = await service.transfers_of(db, plan.id)
    lines[1].amount = D("303")
    await db.flush()
    assert await _match(db, household, plan) == 1  # now the €0 line wins
    assert [t.state for t in await service.transfers_of(db, plan.id)] == ["matched", "todo"]


async def test_unticking_frees_the_entry_and_it_is_never_ticked_again_there(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    entry = await add_tx(
        db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R"
    )
    await _match(db, household, s["plan"])
    line = s["crypto_line"]
    await matching.set_state(db, household.id, household.id, OCT, line.id, "todo")  # type: ignore[attr-defined]
    assert await _match(db, household, s["plan"]) == 0
    await db.refresh(line)
    assert (line.state, line.transaction_id, line.ignored) == ("todo", None, [str(entry.id)])  # type: ignore[attr-defined]
    await db.refresh(entry)
    assert entry.triage_source == "plan"  # its sorting is left alone


async def test_a_matched_entry_deleted_by_an_import_puts_the_line_back_to_do(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    await add_tx(db, s["joint"], "-400", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    await _match(db, household, s["plan"])
    await tx.delete_in_months(db, household.id, [OCT])
    await _match(db, household, s["plan"])
    line = s["crypto_line"]
    await db.refresh(line)
    assert (line.state, line.transaction_id) == ("todo", None)  # type: ignore[attr-defined]


async def test_states_by_hand_and_recording_the_balance(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    line = s["crypto_line"]
    with pytest.raises(Conflict):  # not ticked yet
        await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[attr-defined]
    await matching.set_state(db, household.id, household.id, OCT, line.id, "manual")  # type: ignore[attr-defined]
    await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[attr-defined]
    rows = {r.account.id: r for r in await banking.list_accounts(db, household.id)}
    assert rows[s["crypto"].id].balance.amount == D("1400")  # type: ignore[attr-defined, union-attr]
    with pytest.raises(Conflict):  # once only
        await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[attr-defined]
    with pytest.raises(Conflict):  # a bank account's balance comes from the bank
        await matching.set_state(db, household.id, household.id, OCT, s["saving_line"].id, "manual")  # type: ignore[attr-defined]
        await matching.record_balance(db, household.id, household.id, OCT, s["saving_line"].id)  # type: ignore[attr-defined]
    await matching.set_state(db, household.id, household.id, OCT, s["saving_line"].id, "skipped")  # type: ignore[attr-defined]
    view = await service.get_plan(db, household.id, OCT, TODAY)
    assert view.status == "done"


async def test_an_entry_ticks_one_plan_only(household: Household, db: AsyncSession) -> None:
    s = await _confirmed(household, db)
    await add_tx(
        db, s["joint"], "-400", date(2026, 10, 20), counterparty="Crypto X", remittance="R"
    )
    assert await _match(db, household, s["plan"]) == 1
    nov = MonthlyPlan(
        household_id=household.id,
        month=date(2026, 11, 1),
        confirmed_at=datetime(2026, 10, 3, tzinfo=UTC),
        frozen={},
    )
    db.add(nov)
    await db.flush()
    db.add(
        PlanTransfer(
            plan_id=nov.id,
            account_id=s["crypto"].id,
            share=D("40"),  # type: ignore[attr-defined]
            amount=D("400"),
            state="todo",
            ignored=[],
        )
    )
    await db.flush()
    assert await _match(db, household, nov) == 0


async def test_recording_the_balance_adds_what_the_matched_entry_moved(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)  # Crypto's line is 400, its balance 1000
    await add_tx(db, s["joint"], "-402", date(2026, 10, 5), counterparty="Crypto X", remittance="R")
    assert await _match(db, household, s["plan"]) == 1
    view = await service.get_plan(db, household.id, OCT, TODAY)
    (line,) = [t for t in view.transfers if t.account_id == s["crypto"].id]  # type: ignore[attr-defined]
    assert line.can_record_balance and line.matched is not None
    assert line.matched.amount == D("-402")
    await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[arg-type]
    rows = {r.account.id: r for r in await banking.list_accounts(db, household.id)}
    assert rows[s["crypto"].id].balance.amount == D("1402.00")  # type: ignore[attr-defined, union-attr]


async def test_older_plans_pick_first_when_their_windows_overlap(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    nov = MonthlyPlan(
        household_id=household.id,
        month=date(2026, 11, 1),
        confirmed_at=datetime(2026, 10, 3, tzinfo=UTC),
        frozen={},
    )
    db.add(nov)
    await db.flush()
    db.add(
        PlanTransfer(
            plan_id=nov.id,
            account_id=s["crypto"].id,  # type: ignore[attr-defined]
            share=D("40"),
            amount=D("400"),
            state="todo",
            ignored=[],
        )
    )
    await db.flush()
    entry = await add_tx(
        db, s["joint"], "-400", date(2026, 10, 20), counterparty="Crypto X", remittance="R"
    )
    assert await matching.match_open_plans(db, household.id, date(2026, 10, 21)) == 1
    await db.refresh(s["crypto_line"])
    assert s["crypto_line"].transaction_id == entry.id  # type: ignore[attr-defined]


async def test_an_archived_destination_takes_no_balance(
    household: Household, db: AsyncSession
) -> None:
    s = await _confirmed(household, db)
    line = s["crypto_line"]
    await matching.set_state(db, household.id, household.id, OCT, line.id, "manual")  # type: ignore[attr-defined]
    await banking.archive_account(db, household.id, s["crypto"].id, household.id)  # type: ignore[attr-defined]
    view = await service.get_plan(db, household.id, OCT, TODAY)
    (shown,) = [t for t in view.transfers if t.id == line.id]  # type: ignore[attr-defined]
    assert not shown.can_record_balance
    with pytest.raises(Conflict):
        await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[attr-defined]


async def test_a_double_submit_records_the_balance_once(app: FastAPI, household: Household) -> None:
    factory = app.state.session_factory
    async with factory() as setup:
        s = await _confirmed(household, setup)
        line_id = s["crypto_line"].id  # type: ignore[attr-defined]
        crypto_id = s["crypto"].id  # type: ignore[attr-defined]
        await matching.set_state(setup, household.id, household.id, OCT, line_id, "manual")
        await setup.commit()
    async with factory() as first, factory() as second:
        await matching.record_balance(first, household.id, household.id, OCT, line_id)
        late = asyncio.create_task(
            matching.record_balance(second, household.id, household.id, OCT, line_id)
        )
        await asyncio.sleep(0.5)  # the second waits on the first's lock
        await first.commit()
        with pytest.raises(Conflict):
            await late
        await second.rollback()
    async with factory() as check:
        rows = {r.account.id: r for r in await banking.list_accounts(check, household.id)}
        assert rows[crypto_id].balance.amount == D("1400")  # type: ignore[union-attr]


async def _kraken_destination(household: Household, db: AsyncSession) -> dict[str, object]:
    """As `_confirmed`, with Kraken (kind="exchange") as the investing destination."""
    joint = await bank_account(household, db, name="Joint")
    saving = await bank_account(household, db, name="Saving", uid="u2")
    kraken = await banking.create_exchange_account(
        db, household_id=household.id, actor_id=None, display_name="Kraken", currency="EUR"
    )
    await banking.record_provider_balance(db, kraken.id, household.id, D("250"))
    await balance(db, joint, "1000")
    await role(db, household, joint, "everyday")
    await role(db, household, saving, "savings", share="60")
    await role(db, household, kraken, "investing", share="40", match_text="kraken")
    await service.confirm(
        db, household.id, household.id, OCT, TODAY, acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, OCT)
    assert plan is not None
    plan.confirmed_at = datetime(2026, 10, 3, 8, tzinfo=UTC)
    await db.flush()
    lines = {t.account_id: t for t in await service.transfers_of(db, plan.id)}
    return {"joint": joint, "kraken": kraken, "plan": plan, "line": lines[kraken.id]}


async def test_a_transfer_to_kraken_is_matched_by_the_money_leaving_and_adds_nothing(
    household: Household, db: AsyncSession
) -> None:
    """Kraken has no entries of its own, so its line is ticked by the source's outgoing entry,
    as a manual destination's is (Ruling 106); its cash is Kraken's, so nothing is added."""
    s = await _kraken_destination(household, db)
    entry = await add_tx(
        db, s["joint"], "-400", date(2026, 10, 5), counterparty="Kraken", remittance="DEPOSIT"
    )
    assert await _match(db, household, s["plan"]) == 1
    line = s["line"]
    await db.refresh(line)
    assert (line.state, line.transaction_id, line.balance_recorded_at) == (  # type: ignore[attr-defined]
        "matched",
        entry.id,
        None,
    )
    await db.refresh(entry)
    assert (entry.classification, entry.triage_source) == ("transfer", "plan")
    rows = {r.account.id: r for r in await banking.list_accounts(db, household.id)}
    assert rows[s["kraken"].id].balance.amount == D("250")  # type: ignore[attr-defined, union-attr]
    with pytest.raises(Conflict) as refused:
        await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[attr-defined]
    assert refused.value.detail == "Kraken's cash comes from Kraken"
    view = await service.get_plan(db, household.id, OCT, TODAY)
    (kraken_line,) = [t for t in view.transfers if t.account_id == s["kraken"].id]  # type: ignore[attr-defined]
    assert (kraken_line.kind, kraken_line.can_record_balance) == ("exchange", False)


async def test_a_kraken_destination_takes_the_text_its_transfers_carry(
    household: Household, db: AsyncSession
) -> None:
    """The plan's accounts list Kraken, and its role says what transfers to it look like."""
    from finpanel.modules.plan import accounts
    from finpanel.modules.plan.schemas import PlanAccountIn

    kraken = await banking.create_exchange_account(
        db, household_id=household.id, actor_id=None, display_name="Kraken", currency="EUR"
    )
    await accounts.set_role(
        db,
        household.id,
        household.id,
        kraken.id,
        PlanAccountIn(role="investing", share=D("40"), match_text="kraken"),
        currency="EUR",
    )
    listed = await accounts.settings(
        db, household.id, currency="EUR", rounding="1", today=date(2026, 10, 3)
    )
    (row,) = [a for a in listed.accounts if a.account_id == kraken.id]
    assert (row.kind, row.match_text) == ("exchange", "kraken")
