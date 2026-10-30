# `household` must be declared BEFORE `db` in every signature (see banking/test_models.py).
from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments.models import (
    FxRate,
    Holding,
    Instrument,
    LedgerEntry,
    Price,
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
    child = HouseholdChild(household_id=household.id, name="Leo")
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
    db.add(HouseholdChild(household_id=household.id, name="Leo"))
    await db.flush()
    db.add(HouseholdChild(household_id=household.id, name="LEO"))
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

    child = HouseholdChild(household_id=household.id, name="Leo")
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


# The ledger's rules, kept by the database too: a bug or a hand-edited row can't break them.


@pytest.mark.parametrize(
    ("over", "constraint"),
    [
        ({"type": "sell", "units": Decimal("2")}, "ledger_entry_units_ck"),
        ({"type": "buy", "units": Decimal("-2")}, "ledger_entry_units_ck"),
        ({"type": "opening", "units": Decimal("0")}, "ledger_entry_units_ck"),
        ({"type": "adjust", "units": Decimal("0"), "price": None}, "ledger_entry_units_ck"),
        ({"price": Decimal("0")}, "ledger_entry_price_ck"),
        ({"fees": Decimal("-1")}, "ledger_entry_fees_ck"),
        ({"cash_amount": Decimal("-25")}, "ledger_entry_cash_ck"),
        ({"cash_currency": "EUR"}, "ledger_entry_cash_ck"),
        ({"type": "adjust", "units": Decimal("1")}, "ledger_entry_adjust_ck"),
        (
            {"type": "adjust", "units": Decimal("1"), "price": None, "fees": Decimal("1")},
            "ledger_entry_adjust_ck",
        ),
    ],
)
async def test_a_ledger_entry_breaking_a_rule_is_refused(
    household: Household,
    db: AsyncSession,
    holding: Holding,
    over: dict[str, object],
    constraint: str,
) -> None:
    db.add(_entry(holding, **over))
    with pytest.raises(IntegrityError, match=constraint):
        await db.flush()


@pytest.mark.parametrize(
    "over",
    [
        {
            "type": "sell",
            "units": Decimal("-2"),
            "cash_amount": Decimal("20"),
            "cash_currency": "EUR",
        },
        {"type": "adjust", "units": Decimal("-1"), "price": None},
        {"type": "opening", "units": Decimal("3"), "price": None},
        {"fees": Decimal("0")},
    ],
)
async def test_a_ledger_entry_within_the_rules_is_kept(
    household: Household, db: AsyncSession, holding: Holding, over: dict[str, object]
) -> None:
    db.add(_entry(holding, **over))
    await db.flush()


async def test_a_price_must_be_positive(
    household: Household, db: AsyncSession, instrument: Instrument
) -> None:
    db.add(
        Price(
            instrument_id=instrument.id,
            as_of=datetime(2026, 9, 1, 12, tzinfo=UTC),
            day=date(2026, 9, 1),
            price=Decimal("0"),
            currency="EUR",
            provider="yahoo",
            is_close=False,
        )
    )
    with pytest.raises(IntegrityError, match="price_price_ck"):
        await db.flush()


async def test_an_exchange_rate_must_be_positive(household: Household, db: AsyncSession) -> None:
    db.add(FxRate(day=date(2026, 9, 1), currency="USD", per_eur=Decimal("-1.1")))
    with pytest.raises(IntegrityError, match="fx_rate_per_eur_ck"):
        await db.flush()


@pytest.mark.parametrize(("source", "asset"), [("exchange", None), ("manual", "XBT")])
async def test_only_an_exchange_holding_names_its_asset(
    household: Household,
    db: AsyncSession,
    account: Account,
    instrument: Instrument,
    source: str,
    asset: str | None,
) -> None:
    db.add(
        Holding(
            account_id=account.id, instrument_id=instrument.id, source=source, exchange_asset=asset
        )
    )
    with pytest.raises(IntegrityError, match="holding_exchange_asset_ck"):
        await db.flush()
