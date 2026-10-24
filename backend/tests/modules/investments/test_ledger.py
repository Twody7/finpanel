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
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.db import make_session_factory
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household
from finpanel.modules.investments import instruments, ledger, valuation
from finpanel.modules.investments.errors import Unprocessable
from finpanel.modules.investments.models import FxRate, Holding, Instrument, LedgerEntry
from finpanel.modules.investments.schemas import ChildUnitsIn, DeletedEntry, EntryIn
from tests.modules.investments.conftest import FakeEcb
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
        for r in await banking.list_accounts(db, account.household_id, include_archived=True)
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
    assert result.cash == ledger.CashMove(
        broker.id, Decimal("-264.6000"), "EUR", Decimal("735.4000")
    )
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
    assert result.cash == ledger.CashMove(
        broker.id, Decimal("-160.4000"), "EUR", Decimal("839.6000")
    )
    assert await _cash(db, broker) == Decimal("839.6000")


async def test_a_buy_with_no_rate_that_day_is_refused_without_a_download(
    household: Household,
    db: AsyncSession,
    broker: Account,
    usd_listing: Instrument,
    rates: None,
    fake_ecb: FakeEcb,
    engine: AsyncEngine,
) -> None:
    # Rates are loaded (dollars among them), just none that week: the scheduled fetch's job.
    entry = _entry(broker, usd_listing, day=date(2026, 1, 12), price=Decimal("100"))
    factory = make_session_factory(engine)
    with pytest.raises(Conflict, match="Exchange rates aren't loaded yet: try again in a minute"):
        await ledger.record(db, ACTOR, household.id, entry, rates=factory)
    with pytest.raises(Conflict, match="Exchange rates aren't loaded yet"):
        await ledger.preview(db, household.id, entry, rates=factory)
    assert fake_ecb.calls == []
    # Never saved without the cash it promised.
    assert await _held(db, broker, usd_listing) == Decimal(0)
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_a_currency_the_ecb_does_not_quote_says_so_without_a_download(
    household: Household,
    db: AsyncSession,
    broker: Account,
    rates: None,
    fake_ecb: FakeEcb,
    engine: AsyncEngine,
) -> None:
    twd = await instruments.get_or_create_instrument(
        db, household.id, make_listing(symbol="TWX", currency="TWD", yahoo_symbol="TWX.TW")
    )
    entry = _entry(broker, twd, price=Decimal("100"), fees=None)
    for attempt in (
        ledger.record(db, ACTOR, household.id, entry, rates=make_session_factory(engine)),
        ledger.preview(db, household.id, entry, rates=make_session_factory(engine)),
    ):
        with pytest.raises(Conflict) as refused:
            await attempt
        assert refused.value.detail == (
            "There's no exchange rate for TWD, so finpanel can't move the cash: leave the "
            "price empty, then update the cash by hand"
        )
    assert fake_ecb.calls == []
    # Without a price it is recorded, and no cash moves.
    result = await _record(db, household, _entry(broker, twd, price=None, fees=None))
    assert result.cash is None


async def test_a_buy_before_any_rate_downloads_them_in_a_session_of_its_own(
    household: Household,
    db: AsyncSession,
    broker: Account,
    usd_listing: Instrument,
    fake_ecb: FakeEcb,
    engine: AsyncEngine,
) -> None:
    fake_ecb.days = {date(2026, 10, 21): {"USD": Decimal("1.25")}}
    result = await ledger.record(
        db,
        ACTOR,
        household.id,
        _entry(broker, usd_listing, day=date(2026, 10, 21), price=Decimal("100"), fees=None),
        rates=make_session_factory(engine),
    )
    assert fake_ecb.calls == ["history"]
    assert result.cash is not None and result.cash.amount == Decimal("-160.0000")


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
    assert result.cash == ledger.CashMove(
        broker.id, Decimal("148.0000"), "EUR", Decimal("948.0000")
    )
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


def _undated(account: Account, instrument: Instrument, day: date, **over: Any) -> EntryIn:
    """An entry with no price: no cash moves, so only the units are in question."""
    return _entry(account, instrument, day=day, price=None, fees=None, **over)


async def test_a_sale_dated_before_its_buy_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    """A date typo: the units would be below none between the sale and the buy (I6)."""
    await _record(db, household, _undated(broker, listing, date(2026, 10, 1), units=Decimal(10)))
    before = await _writes(db)
    for entry in (
        _undated(broker, listing, date(2026, 9, 1), type="sell", units=Decimal(5)),
        _undated(broker, listing, date(2026, 9, 1), type="adjust", units=Decimal(-5)),
    ):
        with pytest.raises(Conflict) as refused:
            await _record(db, household, entry)
        assert refused.value.detail == (
            "You held 0 there on that date: pick a later date, or record the buy first"
        )
        with pytest.raises(Conflict) as previewed:
            await ledger.preview(db, household.id, entry)
        assert previewed.value.detail == refused.value.detail
    assert await _writes(db) == before
    # On the buy's day and after, they are there.
    await _record(
        db, household, _undated(broker, listing, date(2026, 10, 1), type="sell", units=Decimal(5))
    )
    assert await _held(db, broker, listing) == Decimal(5)


async def test_a_backdated_sale_cannot_take_units_a_later_sale_already_took(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    await _record(db, household, _undated(broker, listing, date(2026, 9, 1), units=Decimal(10)))
    await _record(
        db, household, _undated(broker, listing, date(2026, 10, 1), type="sell", units=Decimal(8))
    )
    await _record(db, household, _undated(broker, listing, date(2026, 10, 10), units=Decimal(10)))
    # 12 held today and 10 on 15 Sep, but the sale of 8 on 1 Oct leaves only 2 to take
    # before it.
    with pytest.raises(Conflict) as refused:
        await _record(
            db,
            household,
            _undated(broker, listing, date(2026, 9, 15), type="sell", units=Decimal(5)),
        )
    assert refused.value.detail == (
        "Later sales or edits need some of these units: on that date you can take at most 2 there"
    )
    await _record(
        db, household, _undated(broker, listing, date(2026, 9, 15), type="sell", units=Decimal(2))
    )
    assert await _held(db, broker, listing) == Decimal(10)


async def test_deleting_a_buy_a_sale_rests_on_is_refused_even_when_a_later_buy_covers_it(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (first,) = (
        await _record(db, household, _undated(broker, listing, date(2026, 9, 1), units=Decimal(5)))
    ).entries
    await _record(
        db, household, _undated(broker, listing, date(2026, 9, 20), type="sell", units=Decimal(3))
    )
    await _record(db, household, _undated(broker, listing, date(2026, 10, 10), units=Decimal(5)))
    # 7 held today, so the total would allow it; on 20 Sep the sale would take 3 of none.
    with pytest.raises(Conflict) as refused:
        await ledger.delete_entry(db, ACTOR, household.id, first.id)
    assert refused.value.detail == (
        "Later sales or edits took some of these units: delete those first, then this one"
    )
    assert await db.get(LedgerEntry, first.id) is not None


async def test_an_undo_of_a_sale_dated_before_any_buy_left_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (buy,) = (
        await _record(db, household, _undated(broker, listing, date(2026, 9, 1), units=Decimal(5)))
    ).entries
    (sale,) = (
        await _record(
            db,
            household,
            _undated(broker, listing, date(2026, 9, 10), type="sell", units=Decimal(3)),
        )
    ).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, sale.id)
    await ledger.delete_entry(db, ACTOR, household.id, buy.id)
    await _record(db, household, _undated(broker, listing, date(2026, 10, 1), units=Decimal(5)))
    # 5 held today, but none on 10 Sep, the sale's day.
    with pytest.raises(Conflict) as refused:
        await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert refused.value.detail == (
        "You held 0 there on that date: pick a later date, or record the buy first"
    )
    assert await db.get(LedgerEntry, sale.id) is None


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
    await _record(db, household, _entry(other, listing, price=None, fees=None, units=Decimal("5")))
    with pytest.raises(Conflict) as refused:
        await _record(db, household, _entry(broker, listing, type="sell", units=Decimal("1")))
    assert refused.value.detail == "You hold 0 there"
    # Refused before anything was written: no empty holding left behind on this account.
    holdings = (
        await db.execute(
            select(func.count()).select_from(Holding).where(Holding.account_id == broker.id)
        )
    ).scalar_one()
    assert holdings == 0


async def test_a_bank_synced_account_can_hold_securities_but_its_cash_is_the_banks(
    household: Household, db: AsyncSession, bank_account: Account, listing: Instrument
) -> None:
    result = await _record(db, household, _entry(bank_account, listing))
    assert result.cash is None and result.entries[0].cash_amount is None
    assert await _held(db, bank_account, listing) == Decimal(2)
    balances = (await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert balances == 0


async def _wallet(db: AsyncSession, household: Household, manual_kind: str) -> Account:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name=f"Test {manual_kind}",
        manual_kind=manual_kind,
        currency="EUR",
        amount=Decimal("50.0000"),
    )


@pytest.mark.parametrize("manual_kind", ["other", "cash"])
async def test_a_priced_buy_or_sale_in_a_wallet_never_moves_its_cash(
    household: Household, db: AsyncSession, pepe: Instrument, manual_kind: str
) -> None:
    """Ruling 36: only broker or exchange cash follows a priced buy or sale. A hardware wallet
    (a manual "other" account) holds the coins, never the money they cost."""
    wallet = await _wallet(db, household, manual_kind)
    buy = _entry(wallet, pepe, units=Decimal("1000"), price=Decimal("2.46"), fees=Decimal("1"))
    preview = await ledger.preview(db, household.id, buy)
    assert preview.cash is None and preview.converted is False

    bought = await _record(db, household, buy)
    assert bought.cash is None
    assert bought.entries[0].cash_amount is None and bought.entries[0].cash_currency is None
    sold = await _record(
        db, household, _entry(wallet, pepe, type="sell", units=Decimal("400"), price=Decimal("3"))
    )
    assert sold.cash is None and sold.entries[0].cash_amount is None
    assert await _cash(db, wallet) == Decimal("50.0000")
    assert await _held(db, wallet, pepe) == Decimal(600)


async def test_an_undo_into_a_wallet_puts_no_cash_back(
    household: Household, db: AsyncSession, pepe: Instrument
) -> None:
    """An undo payload that carries a cash move (one recorded before Ruling 36, or edited by
    the client) stores none and moves nothing when its account isn't broker or exchange
    cash."""
    wallet = await _wallet(db, household, "other")
    recorded = await _record(db, household, _entry(wallet, pepe, price=Decimal("10")))
    (row,) = recorded.entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, row.id)
    payload = deleted.model_copy(
        update={"cash_amount": Decimal("-21.0000"), "cash_currency": "EUR"}
    )

    restored = await ledger.restore_entry(db, ACTOR, household.id, payload)
    assert restored.cash_amount is None and restored.cash_currency is None
    assert await _cash(db, wallet) == Decimal("50.0000")


async def test_deleting_a_wallet_entry_from_before_ruling_36_gives_its_cash_back_for_good(
    household: Household, db: AsyncSession, pepe: Instrument
) -> None:
    """Not a round trip, on purpose (review M7): a wallet buy recorded before Ruling 36 took
    cash it should never have taken. Its delete gives that back; its undo stores no cash and
    takes none again, so the wallet's balance ends where Ruling 36 says it should be."""
    wallet = await _wallet(db, household, "other")
    recorded = await _record(db, household, _entry(wallet, pepe, price=Decimal("10")))
    (row,) = recorded.entries
    entry = await db.get(LedgerEntry, row.id)
    assert entry is not None
    # As the ledger stored it before Ruling 36, with the cash already gone from the wallet.
    entry.cash_amount, entry.cash_currency = Decimal("-21.0000"), "EUR"
    await banking.adjust_manual_balance(
        db, ACTOR, wallet.id, household.id, Decimal("-21.0000"), reason="test"
    )
    assert await _cash(db, wallet) == Decimal("29.0000")

    deleted = await ledger.delete_entry(db, ACTOR, household.id, row.id)
    assert await _cash(db, wallet) == Decimal("50.0000")
    restored = await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert restored.cash_amount is None
    assert await _cash(db, wallet) == Decimal("50.0000")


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
    with pytest.raises(Conflict) as refused:
        await ledger.delete_entry(db, ACTOR, household.id, buy.id)
    # The problem, then what to do about it.
    assert refused.value.detail == (
        "Later sales or edits took some of these units (you hold 1 there): delete those "
        "first, then this one"
    )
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


async def test_an_entry_dated_after_tomorrow_is_refused(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(valuation, "today", lambda: DAY)
    after_tomorrow = date(2026, 10, 23)
    with pytest.raises(Unprocessable) as refused:
        await _record(db, household, _entry(broker, listing, day=after_tomorrow))
    assert refused.value.detail == ledger.FUTURE
    assert await _held(db, broker, listing) == Decimal(0)
    assert await _cash(db, broker) == Decimal("1000.0000")

    (entry,) = (await _record(db, household, _entry(broker, listing))).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    with pytest.raises(Unprocessable) as refused:
        await ledger.restore_entry(
            db, ACTOR, household.id, deleted.model_copy(update={"day": after_tomorrow})
        )
    assert refused.value.detail == ledger.FUTURE
    assert await db.get(LedgerEntry, entry.id) is None
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_tomorrow_utc_is_taken_for_time_zones_ahead_of_utc(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(valuation, "today", lambda: DAY)
    tomorrow = date(2026, 10, 22)
    (entry,) = (await _record(db, household, _entry(broker, listing, day=tomorrow))).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    restored = await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert restored.day == tomorrow


async def test_an_archived_account_is_read_only_for_the_ledger(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (kept,) = (await _record(db, household, _entry(broker, listing))).entries
    (entry,) = (await _record(db, household, _entry(broker, listing))).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    await banking.archive_account(db, ACTOR, broker.id, household.id)
    archived = "The account is archived: restore it to record entries"
    with pytest.raises(Conflict) as refused:
        await _record(db, household, _entry(broker, listing))
    assert refused.value.detail == archived
    with pytest.raises(Conflict) as refused:
        await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert refused.value.detail == archived
    with pytest.raises(Conflict) as refused:
        await ledger.delete_entry(db, ACTOR, household.id, kept.id)
    assert refused.value.detail == archived
    assert await db.get(LedgerEntry, kept.id) is not None
    assert await _held(db, broker, listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("735.4000")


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


async def test_a_cash_move_that_rounds_to_nothing_is_no_move(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    before = (await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    result = await _record(
        db,
        household,
        _entry(broker, listing, units=Decimal("1"), price=Decimal("0.00001"), fees=None),
    )
    assert result.cash is None and result.entries[0].cash_amount is None
    assert result.entries[0].cash_currency is None
    after = (await db.execute(select(func.count()).select_from(AccountBalance))).scalar_one()
    assert after == before


async def test_delete_then_undo_of_a_sale_takes_its_proceeds_back_and_returns_them(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    await _record(db, household, _entry(broker, listing, price=Decimal("100"), fees=None))
    (sale,) = (
        await _record(
            db,
            household,
            _entry(
                broker, listing, type="sell", units=Decimal("1"), price=Decimal("150"), fees=None
            ),
        )
    ).entries
    assert await _cash(db, broker) == Decimal("950.0000")
    deleted = await ledger.delete_entry(db, ACTOR, household.id, sale.id)
    assert deleted.cash_amount == Decimal("150.0000")
    assert await _cash(db, broker) == Decimal("800.0000")
    assert await _held(db, broker, listing) == Decimal(2)
    restored = await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert restored.id == sale.id and restored.units == Decimal(-1)
    assert await _cash(db, broker) == Decimal("950.0000")
    assert await _held(db, broker, listing) == Decimal(1)


async def test_a_restore_that_would_go_below_zero_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    await _record(db, household, _entry(broker, listing))
    (sale,) = (
        await _record(db, household, _entry(broker, listing, type="sell", units=Decimal("1")))
    ).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, sale.id)
    await _record(db, household, _entry(broker, listing, type="sell", units=Decimal("2")))
    cash = await _cash(db, broker)
    with pytest.raises(Conflict) as refused:
        await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert refused.value.detail == "You hold 0 there"
    assert await db.get(LedgerEntry, sale.id) is None
    assert await _cash(db, broker) == cash


async def test_an_entry_on_a_kraken_holding_cannot_be_deleted_by_hand(
    household: Household, db: AsyncSession, exchange_account: Account, listing: Instrument
) -> None:
    holding = Holding(
        account_id=exchange_account.id,
        instrument_id=listing.id,
        source="exchange",
        exchange_asset="XETH",
    )
    db.add(holding)
    await db.flush()
    entry = LedgerEntry(
        holding_id=holding.id, day=DAY, type="adjust", units=Decimal("1"), source="manual"
    )
    db.add(entry)
    await db.flush()
    with pytest.raises(Conflict) as refused:
        await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    assert refused.value.detail == "Kraken's units come from Kraken"
    assert await db.get(LedgerEntry, entry.id) is not None


async def _deleted_buy(
    db: AsyncSession, household: Household, broker: Account, listing: Instrument
) -> DeletedEntry:
    (entry,) = (await _record(db, household, _entry(broker, listing))).entries
    return await ledger.delete_entry(db, ACTOR, household.id, entry.id)


async def test_an_undo_recreates_a_holding_that_is_gone_under_its_own_id(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    deleted = await _deleted_buy(db, household, broker, listing)
    holding = await db.get(Holding, deleted.holding_id)
    assert holding is not None
    await db.delete(holding)
    await db.flush()
    restored = await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert restored.holding_id == deleted.holding_id
    assert await _held(db, broker, listing) == Decimal(2)
    assert await _cash(db, broker) == Decimal("735.4000")


async def test_an_undo_cannot_move_an_entry_to_another_account(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    deleted = await _deleted_buy(db, household, broker, listing)
    other = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Other broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("500"),
    )
    with pytest.raises(NotFound):
        await ledger.restore_entry(
            db, ACTOR, household.id, deleted.model_copy(update={"account_id": other.id})
        )
    assert await _cash(db, other) == Decimal("500.0000")
    assert await _held(db, other, listing) == Decimal(0)
    holdings = (
        await db.execute(
            select(func.count()).select_from(Holding).where(Holding.account_id == other.id)
        )
    ).scalar_one()
    assert holdings == 0
    assert await db.get(LedgerEntry, deleted.id) is None


async def test_an_undo_cannot_move_an_entry_to_another_instrument(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    usd_listing: Instrument,
) -> None:
    deleted = await _deleted_buy(db, household, broker, listing)
    with pytest.raises(NotFound):
        await ledger.restore_entry(
            db, ACTOR, household.id, deleted.model_copy(update={"instrument_id": usd_listing.id})
        )
    assert await _held(db, broker, usd_listing) == Decimal(0)
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_an_undo_with_an_unknown_holding_or_account_is_not_found(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    deleted = await _deleted_buy(db, household, broker, listing)
    with pytest.raises(NotFound):
        await ledger.restore_entry(
            db, ACTOR, household.id, deleted.model_copy(update={"holding_id": uuid.uuid4()})
        )
    with pytest.raises(NotFound):
        await ledger.restore_entry(
            db, ACTOR, household.id, deleted.model_copy(update={"account_id": uuid.uuid4()})
        )
    with pytest.raises(NotFound):
        await ledger.restore_entry(db, ACTOR, uuid.uuid4(), deleted)
    assert await db.get(LedgerEntry, deleted.id) is None


async def test_an_undo_of_an_entry_still_there_from_another_household_is_not_found(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    (entry,) = (await _record(db, household, _entry(broker, listing))).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    await ledger.restore_entry(db, ACTOR, household.id, deleted)
    # The same id under this household: it's there.
    with pytest.raises(Conflict):
        await ledger.restore_entry(db, ACTOR, household.id, deleted)


async def test_an_undo_that_would_overflow_the_balance_is_refused(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    deleted = await _deleted_buy(db, household, broker, listing)
    forged = deleted.model_copy(update={"cash_amount": Decimal("99999999999999.9999")})
    with pytest.raises(BadRequest):
        await ledger.restore_entry(db, ACTOR, household.id, forged)
    assert await _cash(db, broker) == Decimal("1000.0000")


def _deleted_body(**over: Any) -> dict[str, Any]:
    values: dict[str, Any] = {
        "id": uuid.uuid4(),
        "holding_id": uuid.uuid4(),
        "account_id": uuid.uuid4(),
        "instrument_id": uuid.uuid4(),
        "owner_child_id": None,
        "day": DAY,
        "type": "buy",
        "units": "2",
        "price": "131.80",
        "fees": "1.00",
        "cash_amount": "-264.6000",
        "cash_currency": "EUR",
        "source": "manual",
        "external_id": None,
        "note": None,
    }
    values.update(over)
    return values


@pytest.mark.parametrize(
    "over",
    [
        {"units": "-2"},
        {"type": "sell", "units": "2"},
        {"type": "opening", "units": "-1"},
        {"type": "adjust", "units": "0"},
        {"units": "0.00000000001"},
        {"price": "0"},
        {"price": "-1"},
        {"fees": "-1"},
        {"fees": "0.00001"},
        {"cash_amount": "100000000000000"},
        {"cash_amount": "-100000000000000"},
        {"cash_amount": "1.00001"},
        {"cash_currency": "eur"},
        {"cash_currency": "EURO"},
        {"cash_currency": None},
        {"cash_amount": None},
        {"external_id": "x" * 81},
        {"note": "x" * 201},
        {"owner_child_id": str(uuid.uuid4())},
    ],
)
def test_deleted_entry_refuses_what_the_ledger_never_wrote(over: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        DeletedEntry(**_deleted_body(**over))


def test_deleted_entry_takes_what_delete_entry_returns() -> None:
    assert DeletedEntry(**_deleted_body()).cash_amount == Decimal("-264.6")
    entry = DeletedEntry(
        **_deleted_body(type="sell", units="-1", cash_amount=None, cash_currency=None)
    )
    assert entry.units == Decimal(-1)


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
        {"fees": "1"},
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


# A backdated change queues the snapshot recompute (valuation.py)


async def _queued(db: AsyncSession) -> list[dict[str, Any]]:
    from finpanel.modules.jobs.models import JobRun

    runs = (
        await db.execute(
            select(JobRun)
            .where(JobRun.job_name == "investments.snapshot", JobRun.status == "queued")
            .order_by(JobRun.created_at, JobRun.id)
        )
    ).scalars()
    return [run.payload for run in runs]


@pytest.fixture
def today_is(monkeypatch: pytest.MonkeyPatch) -> None:
    from finpanel.modules.investments import valuation

    monkeypatch.setattr(valuation, "today", lambda: date(2026, 10, 23))


async def test_a_backdated_buy_queues_a_snapshot_recompute_from_its_day(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument, today_is: None
) -> None:
    await _record(
        db, household, _entry(broker, listing, day=date(2026, 9, 15), price=None, fees=None)
    )
    assert await _queued(db) == [{"from": "2026-09-15"}]


async def test_an_entry_dated_today_queues_nothing(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument, today_is: None
) -> None:
    await _record(
        db, household, _entry(broker, listing, day=date(2026, 10, 23), price=None, fees=None)
    )
    assert await _queued(db) == []


async def test_a_recompute_already_waiting_from_as_early_is_not_queued_again(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument, today_is: None
) -> None:
    await _record(
        db, household, _entry(broker, listing, day=date(2026, 9, 15), price=None, fees=None)
    )
    await _record(
        db, household, _entry(broker, listing, day=date(2026, 9, 20), price=None, fees=None)
    )
    await _record(
        db, household, _entry(broker, listing, day=date(2026, 9, 15), price=None, fees=None)
    )
    assert await _queued(db) == [{"from": "2026-09-15"}]
    await _record(
        db, household, _entry(broker, listing, day=date(2026, 9, 1), price=None, fees=None)
    )
    assert await _queued(db) == [{"from": "2026-09-15"}, {"from": "2026-09-01"}]


async def test_deleting_and_restoring_a_backdated_entry_queue_the_recompute(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument, today_is: None
) -> None:
    recorded = await _record(
        db, household, _entry(broker, listing, day=date(2026, 10, 23), price=None, fees=None)
    )
    (row,) = recorded.entries
    row.day = date(2026, 8, 3)
    await db.flush()
    deleted = await ledger.delete_entry(db, ACTOR, household.id, row.id)
    assert await _queued(db) == [{"from": "2026-08-03"}]
    from finpanel.modules.jobs.models import JobRun

    run = (await db.execute(select(JobRun))).scalar_one()
    run.status = "success"
    await db.flush()
    await ledger.restore_entry(db, ACTOR, household.id, deleted)
    assert await _queued(db) == [{"from": "2026-08-03"}]


# The preview: the same plan as record, without the writing


async def _writes(db: AsyncSession) -> list[int]:
    return [
        (await db.execute(select(func.count()).select_from(model))).scalar_one()
        for model in (LedgerEntry, AccountBalance, AuditLog, Holding)
    ]


async def test_preview_says_what_record_then_does_and_writes_nothing(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    entry = _entry(broker, listing)
    before = await _writes(db)
    preview = await ledger.preview(db, household.id, entry)
    assert await _writes(db) == before
    assert preview.units_after == Decimal("2")
    assert preview.cash is not None
    assert (preview.cash.before, preview.cash.after) == (Decimal("1000"), Decimal("735.4"))
    assert preview.converted is False

    result = await _record(db, household, entry)
    assert result.cash is not None
    assert result.cash.balance == preview.cash.after
    assert result.cash.balance - result.cash.amount == preview.cash.before
    assert await _held(db, broker, listing) == preview.units_after


async def test_preview_of_a_sale_counts_what_is_held_and_converts_a_foreign_price(
    household: Household,
    db: AsyncSession,
    broker: Account,
    usd_listing: Instrument,
    rates: None,
) -> None:
    await _record(
        db, household, _entry(broker, usd_listing, units=Decimal("5"), price=None, fees=None)
    )
    sale = _entry(broker, usd_listing, type="sell", units=Decimal("2"), fees=None)
    preview = await ledger.preview(db, household.id, sale)
    assert preview.units_after == Decimal("3")
    assert preview.converted is True
    assert preview.cash is not None
    # 2 x 131.80 USD at 0.80 euro.
    assert preview.cash.after - preview.cash.before == Decimal("210.88")


async def test_preview_refuses_exactly_what_record_refuses(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    exchange_account: Account,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(valuation, "today", lambda: DAY)
    cases: list[EntryIn] = [
        _entry(broker, listing, type="sell"),
        _entry(broker, listing, day=date(2026, 10, 23)),
        _entry(exchange_account, listing),
        _entry(broker, listing, units=Decimal("100000"), price=Decimal("9999999999")),
    ]
    for entry in cases:
        with pytest.raises((Unprocessable, Conflict, BadRequest)) as want:
            await _record(db, household, entry)
        with pytest.raises(type(want.value)) as got:
            await ledger.preview(db, household.id, entry)
        assert got.value.detail == want.value.detail
