from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import sync
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.banking.provider import ProviderTransactionPage
from finpanel.modules.expenses import descriptors, rules, service
from finpanel.modules.expenses.schemas import RuleIn
from finpanel.modules.household.models import Household
from tests.modules.banking.conftest import FakeBankProvider, make_transaction
from tests.modules.expenses.conftest import NOW, bank_account, category

descriptors.register()


def _provider(*txs: object) -> FakeBankProvider:
    p = FakeBankProvider()
    p.pages = [ProviderTransactionPage(tuple(txs), None)]  # type: ignore[arg-type]
    return p


async def _stored(db: AsyncSession, ref: str) -> BankTransaction:
    return (
        await db.execute(select(BankTransaction).where(BankTransaction.dedupe_key == ref))
    ).scalar_one()


async def test_a_sync_sorts_new_rows_by_rule(household: Household, db: AsyncSession) -> None:
    account = await bank_account(household, db)
    food = await category(db, household, "Food")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="supermercado", action="categorise", category_ids=[food]),
    )
    await sync.sync_account(
        db, _provider(make_transaction("-9.99", entry_reference="r1")), account, now=NOW
    )
    row = await _stored(db, "r1")
    assert (row.classification, row.category_id, row.triage_source) == ("categorised", food, "rule")


async def test_a_pending_entry_is_sorted_once_it_books(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    food = await category(db, household, "Food")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="supermercado", action="categorise", category_ids=[food]),
    )
    pending = make_transaction(
        "-9.99",
        entry_reference="r2",
        booked=False,
        booking_date=None,
        transaction_date=date(2026, 9, 29),
    )
    await sync.sync_account(db, _provider(pending), account, now=NOW)
    assert (await _stored(db, "r2")).classification is None
    booked = make_transaction("-9.99", entry_reference="r2", booking_date=date(2026, 9, 30))
    await sync.sync_account(db, _provider(booked), account, now=NOW.replace(hour=12))
    assert (await _stored(db, "r2")).classification == "categorised"


async def test_a_sync_pairs_transfers_across_accounts(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = make_transaction(
        "-500.00", entry_reference="out", counterparty_name=None, remittance_information="TRF"
    )
    into = make_transaction(
        "500.00", entry_reference="in", counterparty_name=None, remittance_information="TRF"
    )
    await sync.sync_account(db, _provider(out), cgd, now=NOW)
    await sync.sync_account(db, _provider(into), rev, now=NOW)
    a, b = await _stored(db, "out"), await _stored(db, "in")
    assert (a.classification, b.classification) == ("transfer", "transfer")
    assert a.transfer_peer_id == b.id


# Hooks see only rows a run created or whose booking content changed. Every routine sync re-reads
# a week of overlap; re-feeding those rows would undo an Unpair or a Clear the person just made.
LATER = NOW + timedelta(hours=6)


async def test_a_resync_does_not_re_pair_an_unpaired_transfer(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = make_transaction(
        "-500.00", entry_reference="out", counterparty_name=None, remittance_information="TRF"
    )
    into = make_transaction(
        "500.00", entry_reference="in", counterparty_name=None, remittance_information="TRF"
    )
    await sync.sync_account(db, _provider(out), cgd, now=NOW)
    await sync.sync_account(db, _provider(into), rev, now=NOW)
    a = await _stored(db, "out")
    assert a.classification == "transfer"
    await service.clear(db, household.id, a.id)
    await sync.sync_account(db, _provider(out), cgd, now=LATER)
    await sync.sync_account(db, _provider(into), rev, now=LATER)
    a, b = await _stored(db, "out"), await _stored(db, "in")
    assert (a.classification, a.transfer_peer_id) == (None, None)
    assert (b.classification, b.transfer_peer_id) == (None, None)


async def test_a_resync_does_not_re_sort_a_cleared_row(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    food = await category(db, household, "Food")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="supermercado", action="categorise", category_ids=[food]),
    )
    tx = make_transaction("-9.99", entry_reference="r3")
    await sync.sync_account(db, _provider(tx), account, now=NOW)
    row = await _stored(db, "r3")
    assert row.triage_source == "rule"
    await service.clear(db, household.id, row.id)
    await sync.sync_account(db, _provider(tx), account, now=LATER)
    row = await _stored(db, "r3")
    assert (row.classification, row.category_id, row.triage_source) == (None, None, None)


async def test_a_corrected_amount_is_handed_to_the_hooks_again(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = make_transaction(
        "-500.00", entry_reference="out", counterparty_name=None, remittance_information="TRF"
    )
    await sync.sync_account(db, _provider(out), cgd, now=NOW)
    wrong = make_transaction(
        "499.00", entry_reference="in", counterparty_name=None, remittance_information="TRF"
    )
    await sync.sync_account(db, _provider(wrong), rev, now=NOW)
    assert (await _stored(db, "in")).classification is None
    corrected = make_transaction(
        "500.00", entry_reference="in", counterparty_name=None, remittance_information="TRF"
    )
    await sync.sync_account(db, _provider(corrected), rev, now=LATER)
    a, b = await _stored(db, "out"), await _stored(db, "in")
    assert (a.classification, b.classification) == ("transfer", "transfer")
    assert b.transfer_peer_id == a.id
