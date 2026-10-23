# `household` must be declared BEFORE `db` in every signature (see banking/test_models.py).
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments.models import (
    Holding,
    Instrument,
    LedgerEntry,
    ValuationSnapshot,
)


def _entry(holding: Holding, **over: object) -> LedgerEntry:
    fields: dict[str, object] = dict(
        holding_id=holding.id,
        day=date(2026, 9, 1),
        type="buy",
        units=Decimal("2.5"),
        price=Decimal("10"),
        source="manual",
    )
    fields.update(over)
    return LedgerEntry(**fields)  # type: ignore[arg-type]


async def test_a_ledger_entry_belongs_to_the_household_unless_a_child_is_named(
    household: Household, db: AsyncSession, account: Account, holding: Holding
) -> None:
    entry = _entry(holding)
    db.add(entry)
    await db.flush()
    assert entry.owner_child_id is None
    assert account.owner_child_id is None


async def test_removing_a_child_gives_their_units_and_accounts_back_to_the_household(
    household: Household, db: AsyncSession, account: Account, holding: Holding
) -> None:
    child = HouseholdChild(household_id=household.id, name="Ana")
    db.add(child)
    await db.flush()
    entry = _entry(holding, owner_child_id=child.id)
    db.add(entry)
    account.owner_child_id = child.id
    await db.flush()

    await db.delete(child)
    await db.flush()
    await db.refresh(entry)
    await db.refresh(account)
    assert entry.owner_child_id is None
    assert account.owner_child_id is None


async def test_child_names_are_unique_ignoring_case(household: Household, db: AsyncSession) -> None:
    db.add(HouseholdChild(household_id=household.id, name="Ana"))
    await db.flush()
    db.add(HouseholdChild(household_id=household.id, name="ANA"))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_one_snapshot_per_owner_and_day(household: Household, db: AsyncSession) -> None:
    def snap(child_id: object = None) -> ValuationSnapshot:
        return ValuationSnapshot(
            household_id=household.id,
            owner_child_id=child_id,
            day=date(2026, 9, 1),
            value=Decimal("100"),
            currency="EUR",
            added=Decimal("0"),
            by_kind={"etf": "100.0000"},
            missing=0,
        )

    child = HouseholdChild(household_id=household.id, name="Ana")
    db.add(child)
    db.add(snap())
    await db.flush()
    db.add(snap(child.id))  # one per child is allowed
    await db.flush()

    async with db.begin_nested():
        db.add(snap())  # a second household row, NULL owner, is a duplicate
        with pytest.raises(IntegrityError):
            await db.flush()
    async with db.begin_nested():
        db.add(snap(child.id))
        with pytest.raises(IntegrityError):
            await db.flush()


async def test_a_holding_is_unique_per_account_instrument_and_asset(
    db: AsyncSession, account: Account, instrument: Instrument, holding: Holding
) -> None:
    db.add(Holding(account_id=account.id, instrument_id=instrument.id, source="manual"))
    with pytest.raises(IntegrityError):  # NULL exchange_asset still counts as a duplicate
        await db.flush()


async def test_deleting_an_account_removes_its_holdings_and_entries(
    household: Household, db: AsyncSession, account: Account, holding: Holding
) -> None:
    entry = _entry(holding)
    db.add(entry)
    await db.flush()

    await db.delete(account)
    await db.flush()
    db.expunge_all()
    assert (await db.execute(select(Holding))).scalars().all() == []
    assert (await db.execute(select(LedgerEntry))).scalars().all() == []
    # The instrument belongs to the household, not the account.
    assert (await db.execute(select(Instrument))).scalars().all() != []


async def test_a_ledger_entry_type_is_checked(db: AsyncSession, holding: Holding) -> None:
    db.add(_entry(holding, type="gift"))
    with pytest.raises(IntegrityError):
        await db.flush()


async def test_an_external_id_is_unique_per_holding(db: AsyncSession, holding: Holding) -> None:
    db.add(_entry(holding, external_id="abc"))
    await db.flush()
    db.add(_entry(holding, external_id="abc"))
    with pytest.raises(IntegrityError):
        await db.flush()
