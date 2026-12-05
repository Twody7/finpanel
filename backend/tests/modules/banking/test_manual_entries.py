from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import func, insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category

DAY = date(2026, 9, 12)


def _fields(amount: str = "-3.50", description: str = "Corner Bakery") -> tx.ManualFields:
    return tx.ManualFields(DAY, Decimal(amount), description)


async def test_a_manual_entry_is_booked_on_its_date_in_the_accounts_currency(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    entry_id = await tx.create_manual(db, household.id, account.id, _fields())
    row = await db.get(BankTransaction, entry_id)
    assert row is not None
    assert (row.source, row.status, row.effective_date, row.booking_date, row.currency) == (
        "manual",
        "booked",
        DAY,
        DAY,
        "EUR",
    )
    assert (row.counterparty_name, row.remittance_information) == ("Corner Bakery", None)
    assert row.amount == Decimal("-3.50")
    assert row.dedupe_key.startswith("manual:")
    (listed,) = await tx.rows_by_ids(db, household.id, [entry_id])
    assert listed.source == "manual"


async def test_an_archived_or_foreign_account_takes_no_manual_entry(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    account.archived_at = datetime(2026, 9, 1, tzinfo=UTC)
    await db.flush()
    with pytest.raises(Conflict):
        await tx.create_manual(db, household.id, account.id, _fields())
    with pytest.raises(NotFound):
        await tx.create_manual(db, household.id, uuid.uuid4(), _fields())


async def test_only_manual_entries_can_be_changed_or_deleted(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    synced = await add_tx(db, account, "-3.50", DAY)
    with pytest.raises(tx.NotManual):
        await tx.update_manual(db, household.id, synced.id, _fields("-4.00"))
    with pytest.raises(tx.NotManual):
        await tx.delete_manual(db, household.id, synced.id)


async def test_an_automatic_outcome_goes_when_what_it_rested_on_changes(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    food = await category(db, household, "Food")
    entry_id = await tx.create_manual(db, household.id, account.id, _fields())
    await tx.set_outcome(
        db, household.id, [entry_id], classification="categorised", category_id=food, source="rule"
    )
    before, snaps = await tx.update_manual(
        db, household.id, entry_id, _fields("-4.20", "Village Butcher")
    )
    assert before == _fields()
    assert [s.triage_source for s in snaps] == ["rule"]
    row = await db.get(BankTransaction, entry_id)
    assert row is not None
    assert (row.classification, row.amount, row.counterparty_name) == (
        None,
        Decimal("-4.20"),
        "Village Butcher",
    )
    # A person's own choice stays, whatever changes.
    await tx.set_outcome(
        db, household.id, [entry_id], classification="categorised", category_id=food
    )
    _, snaps = await tx.update_manual(
        db, household.id, entry_id, _fields("-5.00", "Village Butcher")
    )
    assert snaps == []
    assert row.classification == "categorised"


async def test_deleting_a_paired_entry_releases_its_peer_and_restore_puts_both_back(
    household: Household, db: AsyncSession
) -> None:
    everyday = await bank_account(household, db)
    savings = await bank_account(household, db, name="Savings", uid="u2")
    entry_id = await tx.create_manual(
        db, household.id, everyday.id, _fields("-50.00", "To savings")
    )
    into = await add_tx(db, savings, "50.00", DAY, counterparty=None, remittance="TRANSFER IN")
    await tx.pair_transfer(db, household.id, entry_id, into.id, source="manual")
    record, snaps = await tx.delete_manual(db, household.id, entry_id)
    assert record == tx.ManualRecord(entry_id, everyday.id, _fields("-50.00", "To savings"), DAY)
    assert [s.id for s in snaps] == [entry_id, into.id]
    assert await db.get(BankTransaction, entry_id) is None
    assert (into.classification, into.transfer_peer_id) == (None, None)
    # Undo: the same id, then the snapshots, which bring the pair back.
    await tx.create_manual(db, household.id, everyday.id, record.fields, entry_id=record.id)
    await tx.restore(db, household.id, snaps, valid_rule_ids=set())
    assert into.transfer_peer_id == entry_id
    with pytest.raises(Conflict):
        await tx.create_manual(db, household.id, everyday.id, record.fields, entry_id=record.id)


async def test_a_plan_match_goes_when_the_entry_it_rested_on_changes(
    household: Household, db: AsyncSession
) -> None:
    account = await bank_account(household, db)
    entry_id = await tx.create_manual(db, household.id, account.id, _fields("-50.00", "To savings"))
    assert await tx.mark_plan_transfer(db, household.id, entry_id)
    _, snaps = await tx.update_manual(db, household.id, entry_id, _fields("-60.00", "To savings"))
    assert [(s.id, s.triage_source) for s in snaps] == [(entry_id, "plan")]
    row = await db.get(BankTransaction, entry_id)
    assert row is not None
    assert (row.classification, row.triage_source) == (None, None)


async def test_a_restore_that_loses_the_race_for_its_id_is_a_conflict(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = await bank_account(household, db)
    entry_id = uuid.uuid4()
    original_get = db.get

    async def get_racing(entity: object, ident: object, **kw: object) -> object:
        # Another request puts the entry back between the check and the insert.
        if entity is BankTransaction and ident == entry_id:
            await db.execute(
                insert(BankTransaction).values(
                    id=entry_id,
                    household_id=household.id,
                    account_id=account.id,
                    dedupe_key=f"manual:{uuid.uuid4()}",
                    amount=Decimal("-3.50"),
                    currency="EUR",
                    status="booked",
                    booking_date=DAY,
                    effective_date=DAY,
                    counterparty_name="Corner Bakery",
                    raw={},
                    last_seen_at=datetime(2026, 9, 12, tzinfo=UTC),
                    source="manual",
                )
            )
            return None
        return await original_get(entity, ident, **kw)  # type: ignore[call-overload]

    monkeypatch.setattr(db, "get", get_racing)
    with pytest.raises(Conflict):
        await tx.create_manual(db, household.id, account.id, _fields(), entry_id=entry_id)
    monkeypatch.undo()
    # Only the savepoint was rolled back: the session goes on, with the winner's row.
    count = select(func.count()).select_from(BankTransaction)
    assert (await db.execute(count)).scalar_one() == 1
    await tx.create_manual(db, household.id, account.id, _fields())
    assert (await db.execute(count)).scalar_one() == 2
