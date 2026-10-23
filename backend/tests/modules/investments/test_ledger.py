"""The ledger: buys, sales and unit edits, and the broker cash they move.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household
from finpanel.modules.investments import instruments, ledger
from finpanel.modules.investments.models import FxRate, Holding, Instrument, LedgerEntry
from finpanel.modules.investments.schemas import ChildUnitsIn, EntryIn
from tests.modules.investments.conftest import listing as make_listing

ACTOR = uuid.uuid4()
DAY = date(2026, 10, 21)


@pytest.fixture
async def broker(household: Household, db: AsyncSession) -> Account:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Test broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("1000.0000"),
    )


@pytest.fixture
async def listing(household: Household, db: AsyncSession) -> Instrument:
    return await instruments.get_or_create_instrument(db, household.id, make_listing())


@pytest.fixture
async def usd_listing(household: Household, db: AsyncSession) -> Instrument:
    return await instruments.get_or_create_instrument(
        db,
        household.id,
        make_listing(
            kind="stock", symbol="UUU", exchange="NYQ", currency="USD", yahoo_symbol="UUU"
        ),
    )


@pytest.fixture
async def pepe(household: Household, db: AsyncSession) -> Instrument:
    return await instruments.get_or_create_instrument(
        db,
        household.id,
        make_listing(
            kind="crypto",
            name="Pepe",
            symbol="PEPE",
            exchange="CRYPTO",
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id="pepe",
        ),
    )


@pytest.fixture
async def rates(db: AsyncSession) -> None:
    # One euro buys 1.25 dollars: a dollar is 0.80 euro.
    db.add(FxRate(day=date(2026, 10, 20), currency="USD", per_eur=Decimal("1.25")))
    await db.flush()


async def _account(db: AsyncSession, household: Household, kind: str) -> Account:
    account = Account(
        household_id=household.id, kind=kind, display_name=f"Test {kind}", currency="EUR"
    )
    db.add(account)
    await db.flush()
    return account


@pytest.fixture
async def bank_account(household: Household, db: AsyncSession) -> Account:
    return await _account(db, household, "bank")


@pytest.fixture
async def exchange_account(household: Household, db: AsyncSession) -> Account:
    return await _account(db, household, "exchange")


def _entry(account: Account, instrument: Instrument, **over: Any) -> EntryIn:
    values: dict[str, Any] = {
        "type": "buy",
        "instrument_id": instrument.id,
        "account_id": account.id,
        "day": DAY,
        "units": Decimal("2"),
        "price": Decimal("131.80"),
        "fees": Decimal("1.00"),
    }
    values.update(over)
    return EntryIn(**values)


async def _cash(db: AsyncSession, account: Account) -> Decimal:
    (row,) = [
        r
        for r in await banking.list_accounts(db, account.household_id)
        if r.account.id == account.id
    ]
    assert row.balance is not None
    return row.balance.amount


async def _held(db: AsyncSession, account: Account, instrument: Instrument) -> Decimal:
    holding = (
        await db.execute(
            select(Holding).where(
                Holding.account_id == account.id, Holding.instrument_id == instrument.id
            )
        )
    ).scalar_one_or_none()
    if holding is None:
        return Decimal(0)
    return await ledger.units_held(db, holding.id, None)


async def _record(db: AsyncSession, household: Household, entry: EntryIn) -> ledger.RecordResult:
    return await ledger.record(db, ACTOR, household.id, entry)


async def test_buying_more_adds_units_and_takes_the_cost_off_the_brokers_cash(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    result = await _record(db, household, _entry(broker, listing))
    (entry,) = result.entries
    assert entry.type == "buy" and entry.units == Decimal(2) and entry.source == "manual"
    assert entry.cash_amount == Decimal("-264.6000") and entry.cash_currency == "EUR"
    assert result.cash == ledger.CashMove(broker.id, Decimal("-264.6000"), "EUR")
    assert await _held(db, broker, listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("735.4000")
    holding = await db.get(Holding, entry.holding_id)
    assert holding is not None and holding.source == "manual"

    # Buying more finds the same holding.
    again = await _record(db, household, _entry(broker, listing, units=Decimal("1"), fees=None))
    assert again.entries[0].holding_id == entry.holding_id
    assert await _held(db, broker, listing) == Decimal(3)
    assert await _cash(db, broker) == Decimal("603.6000")


async def test_a_buy_without_a_price_leaves_cash_alone(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    result = await _record(db, household, _entry(broker, listing, price=None, fees=None))
    assert result.cash is None and result.entries[0].cash_amount is None
    assert await _held(db, broker, listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_a_usd_buy_converts_its_cost_at_that_days_rate(
    household: Household, db: AsyncSession, broker: Account, usd_listing: Instrument, rates: None
) -> None:
    # 2 x 100 + 0.50 = 200.50 USD, at 0.80 = 160.40 EUR (the rate is the day before's).
    result = await _record(
        db,
        household,
        _entry(broker, usd_listing, price=Decimal("100"), fees=Decimal("0.50")),
    )
    assert result.cash == ledger.CashMove(broker.id, Decimal("-160.4000"), "EUR")
    assert await _cash(db, broker) == Decimal("839.6000")


async def test_a_buy_with_no_rate_that_day_moves_no_cash(
    household: Household, db: AsyncSession, broker: Account, usd_listing: Instrument, rates: None
) -> None:
    result = await _record(
        db, household, _entry(broker, usd_listing, day=date(2026, 1, 12), price=Decimal("100"))
    )
    assert result.cash is None and result.entries[0].cash_amount is None
    assert await _held(db, broker, usd_listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_a_sale_adds_what_it_fetched_less_fees(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    await _record(db, household, _entry(broker, listing, price=Decimal("100"), fees=None))
    result = await _record(
        db,
        household,
        _entry(broker, listing, type="sell", units=Decimal("1"), price=Decimal("150"), fees=2),
    )
    (entry,) = result.entries
    assert entry.units == Decimal(-1)
    assert result.cash == ledger.CashMove(broker.id, Decimal("148.0000"), "EUR")
    assert await _held(db, broker, listing) == Decimal(1)
    assert await _cash(db, broker) == Decimal("948.0000")


async def test_selling_more_than_you_hold_there_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    await _record(db, household, _entry(broker, listing))
    with pytest.raises(Conflict) as refused:
        await _record(db, household, _entry(broker, listing, type="sell", units=Decimal("3")))
    assert refused.value.detail == "You hold 2 there"
    assert await _held(db, broker, listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("735.4000")


async def test_units_held_in_another_account_cannot_be_sold_from_this_one(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    other = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Other broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("0"),
    )
    await _record(db, household, _entry(other, listing, price=None, units=Decimal("5")))
    with pytest.raises(Conflict) as refused:
        await _record(db, household, _entry(broker, listing, type="sell", units=Decimal("1")))
    assert refused.value.detail == "You hold 0 there"


async def test_a_bank_synced_account_can_hold_securities_but_its_cash_is_the_banks(
    household: Household, db: AsyncSession, bank_account: Account, listing: Instrument
) -> None:
    result = await _record(db, household, _entry(bank_account, listing))
    assert result.cash is None and result.entries[0].cash_amount is None
    assert await _held(db, bank_account, listing) == Decimal(2)
    balances = (await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert balances == 0


async def test_units_at_kraken_cannot_be_recorded_by_hand(
    household: Household, db: AsyncSession, exchange_account: Account, listing: Instrument
) -> None:
    with pytest.raises(Conflict) as refused:
        await _record(db, household, _entry(exchange_account, listing))
    assert refused.value.detail == "Kraken's units come from Kraken"
    holdings = (await db.execute(select(func.count()).select_from(Holding))).scalar_one()
    assert holdings == 0


async def test_an_adjustment_changes_units_and_never_cash(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    await _record(db, household, _entry(broker, listing))
    up = await _record(
        db,
        household,
        _entry(broker, listing, type="adjust", units=Decimal("0.5"), price=None, fees=None),
    )
    down = await _record(
        db,
        household,
        _entry(broker, listing, type="adjust", units=Decimal("-1.5"), price=None, fees=None),
    )
    assert up.cash is None and down.cash is None
    assert down.entries[0].units == Decimal("-1.5")
    assert await _held(db, broker, listing) == Decimal(1)
    assert await _cash(db, broker) == Decimal("735.4000")
    with pytest.raises(Conflict) as refused:
        await _record(
            db,
            household,
            _entry(broker, listing, type="adjust", units=Decimal("-2"), price=None, fees=None),
        )
    assert refused.value.detail == "You hold 1 there"


async def test_delete_then_undo_puts_the_entry_and_the_cash_back(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    result = await _record(db, household, _entry(broker, listing, note="Monthly buy"))
    (entry,) = result.entries
    entry_id, holding_id = entry.id, entry.holding_id

    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry_id)
    assert deleted.id == entry_id and deleted.cash_amount == Decimal("-264.6000")
    assert await db.get(LedgerEntry, entry_id) is None
    assert await _held(db, broker, listing) == Decimal(0)
    assert await _cash(db, broker) == Decimal("1000.0000")

    restored = await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert restored.id == entry_id and restored.holding_id == holding_id
    assert (restored.type, restored.units, restored.price, restored.fees) == (
        "buy",
        Decimal(2),
        Decimal("131.80"),
        Decimal("1.00"),
    )
    assert restored.note == "Monthly buy" and restored.day == DAY
    assert restored.cash_amount == Decimal("-264.6000")
    assert await _held(db, broker, listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("735.4000")

    actions = (
        await db.execute(
            select(AuditLog.action)
            .where(AuditLog.target_id == str(entry_id))
            .order_by(AuditLog.created_at, AuditLog.id)
        )
    ).scalars()
    assert list(actions) == [
        "investments.entry_recorded",
        "investments.entry_deleted",
        "investments.entry_restored",
    ]


async def test_an_entry_that_is_still_there_cannot_be_restored_twice(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (entry,) = (await _record(db, household, _entry(broker, listing))).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    await ledger.restore_entry(db, ACTOR, household.id, deleted)
    with pytest.raises(Conflict):
        await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert await _cash(db, broker) == Decimal("735.4000")


async def test_deleting_a_buy_that_was_since_sold_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (buy,) = (await _record(db, household, _entry(broker, listing))).entries
    await _record(db, household, _entry(broker, listing, type="sell", units=Decimal("1")))
    with pytest.raises(Conflict):
        await ledger.delete_entry(db, ACTOR, household.id, buy.id)
    assert await _held(db, broker, listing) == Decimal(1)


async def test_another_households_account_instrument_or_entry_is_not_found(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (entry,) = (await _record(db, household, _entry(broker, listing))).entries
    stranger = uuid.uuid4()
    with pytest.raises(NotFound):
        await ledger.record(db, ACTOR, stranger, _entry(broker, listing))
    with pytest.raises(NotFound):
        await ledger.delete_entry(db, ACTOR, stranger, entry.id)
    with pytest.raises(NotFound):
        await ledger.delete_entry(db, ACTOR, household.id, uuid.uuid4())
    with pytest.raises(NotFound):
        await ledger.record(
            db, ACTOR, household.id, _entry(broker, listing, instrument_id=uuid.uuid4())
        )


async def test_tiny_prices_and_long_decimals_stay_exact(
    household: Household, db: AsyncSession, broker: Account, pepe: Instrument
) -> None:
    result = await _record(
        db,
        household,
        _entry(broker, pepe, units=Decimal("1737726"), price=Decimal("0.0000042"), fees=None),
    )
    (entry,) = result.entries
    assert result.cash is not None and result.cash.amount == Decimal("-7.2984")
    assert entry.units == Decimal("1737726") and entry.price == Decimal("0.0000042")
    assert await _held(db, broker, pepe) == Decimal("1737726")
    assert await _cash(db, broker) == Decimal("992.7016")
    await _record(
        db,
        household,
        _entry(broker, pepe, type="adjust", units=Decimal("0.0000000001"), price=None, fees=None),
    )
    assert await _held(db, broker, pepe) == Decimal("1737726.0000000001")


async def test_a_cost_too_large_for_an_account_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    with pytest.raises(BadRequest):
        await _record(
            db, household, _entry(broker, listing, units=Decimal("1e10"), price=Decimal("1e5"))
        )
    assert await _cash(db, broker) == Decimal("1000.0000")


def _body(**over: Any) -> dict[str, Any]:
    values: dict[str, Any] = {
        "type": "buy",
        "instrument_id": uuid.uuid4(),
        "account_id": uuid.uuid4(),
        "day": DAY,
        "units": "2",
    }
    values.update(over)
    return values


@pytest.mark.parametrize(
    "over",
    [
        {"units": "0"},
        {"units": "-1"},
        {"type": "sell", "units": "-1"},
        {"type": "adjust", "units": "0"},
        {"price": "0"},
        {"fees": "-1"},
        {"type": "adjust", "units": "1", "price": "10"},
        {"type": "adjust", "units": "1", "fees": "1"},
        {"type": "opening"},
        {"units": "0.00000000001"},
        {"owner_child_id": str(uuid.uuid4())},
        {"children": [{"child_id": str(uuid.uuid4()), "units": "1"}]},
    ],
)
def test_entry_in_refuses_what_the_ledger_cannot_take(over: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        EntryIn(**_body(**over))


def test_entry_in_takes_a_signed_adjustment() -> None:
    entry = EntryIn(**_body(type="adjust", units="-0.25"))
    assert entry.units == Decimal("-0.25") and entry.children == []
    assert ChildUnitsIn(child_id=uuid.uuid4(), units=Decimal("1")).units == Decimal(1)
