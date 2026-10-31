"""Kraken, read-only: connecting with a key, syncing its coins into the ledger and its fiat
into the account's cash, and every hand-written path into a Kraken account refused.

Kraken itself is the suite's fake (`fake_exchange`, tests/conftest.py) and CoinGecko's search
the fake pricing's; nothing reaches the network. Keys, secrets, coins and figures are
invented. Every test lists `household` before `db` (see test_ledger.py).
"""

from __future__ import annotations

import asyncio
import base64
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr, ValidationError
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.audit import AuditLog
from finpanel.core.errors import Conflict, NotFound
from finpanel.core.registry import account_archiving
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import ledger, service, valuation
from finpanel.modules.investments.exchange import jobs as exchange_jobs
from finpanel.modules.investments.exchange import service as exchange
from finpanel.modules.investments.exchange.provider import (
    ExchangeAuthError,
    ExchangeBalance,
    ExchangeNonceRejected,
    ExchangePermissionError,
    ExchangeRateLimited,
    ExchangeUnavailable,
)
from finpanel.modules.investments.models import (
    ExchangeConnection,
    FxRate,
    Holding,
    Instrument,
    LedgerEntry,
    Price,
    ValuationSnapshot,
)
from finpanel.modules.investments.pricing.provider import Listing, PriceUnavailable
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.investments.schemas import DeletedEntry, EntryIn
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.worker.runner import JobContext
from tests.conftest import MASTER_KEY, FakeExchange
from tests.modules.investments.conftest import FakePricing

ACTOR = uuid.uuid4()
TODAY = date(2026, 10, 23)
BASE = "/api/v1/investments"
# Invented: what a Kraken key and its private key look like, and nothing more.
KEY = "TESTKEYzz0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdefgh"
SECRET = base64.b64encode(b"an invented private key, used by these tests only").decode()
COINS = {"BTC": "bitcoin", "ETH": "ethereum", "DOT": "polkadot"}


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


@pytest.fixture(autouse=True)
def _pricing(fake_pricing: FakePricing) -> FakePricing:
    """CoinGecko's search knows the coins in `COINS`, each under its ticker alone."""

    async def search(query: str) -> list[Listing]:
        fake_pricing.coingecko.calls.append(f"search:{query}")
        cid = COINS.get(query)
        if cid is None:
            return []
        return [
            Listing(
                kind="crypto",
                name=cid.title(),
                symbol=query,
                exchange="CoinGecko",
                currency="USD",
                coingecko_id=cid,
            )
        ]

    fake_pricing.coingecko.search = search  # type: ignore[method-assign]
    return fake_pricing


@pytest.fixture
def keys() -> DataKeyProvider:
    return DataKeyProvider(base64.b64decode(MASTER_KEY))


@pytest.fixture
def svc(db: AsyncSession, keys: DataKeyProvider) -> SettingsService:
    return SettingsService(db, keys)


@pytest.fixture
def pricing(fake_pricing: FakePricing, svc: SettingsService) -> Pricing:
    return fake_pricing.build(svc)


def balances(**codes: str) -> list[ExchangeBalance]:
    """`XXBT="0.5"` → Kraken's `XXBT` holding 0.5; a dotted code as `XBT_M="0.1"`."""
    return [ExchangeBalance(code.replace("_", "."), Decimal(u)) for code, u in codes.items()]


async def _connect(
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    household: Household,
    *,
    name: str = "Kraken",
    key: str = KEY,
    another: bool = False,
) -> Account:
    """Connect (which only queues the first sync, Ruling 103 M8), then run that sync here."""
    connected = await exchange.connect(
        db,
        keys,
        ACTOR,
        household.id,
        display_name=name,
        key=SecretStr(key),
        secret=SecretStr(SECRET),
        another=another,
    )
    assert connected.sync_run.payload == {"account_id": str(connected.account_id)}
    await exchange.sync_account(db, keys, svc, pricing, connected.account_id)
    return await banking.get_account(db, connected.account_id, household.id)


async def _holdings(db: AsyncSession, account: Account) -> dict[str, Decimal]:
    """The account's units per instrument symbol, from the ledger."""
    rows = await db.execute(
        select(Instrument.symbol, func.sum(LedgerEntry.units))
        .join(Holding, Holding.instrument_id == Instrument.id)
        .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
        .where(Holding.account_id == account.id)
        .group_by(Instrument.symbol)
    )
    return {symbol: Decimal(units).normalize() for symbol, units in rows.tuples()}


async def _entries(db: AsyncSession, account: Account) -> list[tuple[str, str, Decimal]]:
    rows = await db.execute(
        select(Instrument.symbol, LedgerEntry.type, LedgerEntry.units)
        .join(Holding, Holding.instrument_id == Instrument.id)
        .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
        .where(Holding.account_id == account.id)
        .order_by(LedgerEntry.day, Instrument.symbol)
    )
    return [(s, t, Decimal(u).normalize()) for s, t, u in rows.tuples()]


async def _apply(
    db: AsyncSession, svc: SettingsService, pricing: Pricing, account: Account, **codes: str
) -> exchange.ApplyResult:
    return await exchange.apply_balances(
        db, svc, pricing, account.id, account.household_id, balances(**codes)
    )


# Connecting and what a sync writes


async def test_staked_and_earn_codes_add_to_the_same_coin(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    """Kraken's staked, earn and legacy codes are one coin each (Ruling 97): one holding per
    coin in the account, holding them all, and CoinGecko asked once per coin."""
    fake_exchange.balances = balances(
        XXBT="0.5", XBT_M="0.25", XETH="2", ETH2_S="1", ETH_F="0.5", DOT_S="10"
    )
    account = await _connect(db, keys, svc, pricing, household)

    assert account.kind == "exchange" and account.provider_name == "Kraken"
    assert account.manual_kind is None
    assert await _holdings(db, account) == {
        "BTC": Decimal("0.75"),
        "ETH": Decimal("3.5"),
        "DOT": Decimal("10"),
    }
    held = list(
        (await db.execute(select(Holding).where(Holding.account_id == account.id))).scalars()
    )
    assert sorted(h.exchange_asset or "" for h in held) == ["BTC", "DOT", "ETH"]
    assert all(h.source == "exchange" for h in held)
    rows = list(
        (
            await db.execute(
                select(LedgerEntry).where(LedgerEntry.holding_id.in_([h.id for h in held]))
            )
        ).scalars()
    )
    assert len(rows) == 3
    assert all(
        (r.type, r.source, r.day, r.price, r.cash_amount, r.owner_child_id)
        == ("opening", "kraken", TODAY, None, None, None)
        for r in rows
    )
    coins = {
        i.symbol: i.coingecko_id
        for i in (await db.execute(select(Instrument))).scalars()
        if i.kind == "crypto"
    }
    assert coins == {"BTC": "bitcoin", "ETH": "ethereum", "DOT": "polkadot"}
    searched = [c for c in pricing.coingecko.calls if c.startswith("search:")]  # type: ignore[attr-defined]
    assert sorted(searched) == ["search:BTC", "search:DOT", "search:ETH"]


async def test_fiat_becomes_the_accounts_cash(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    """Fiat is the account's provider balance, in the household's currency when Kraken lists
    it (Ruling 113), every fiat summed at the day's ECB rate; a fiat with no rate is left out
    and named (Ruling 95), and once the account has a balance, the sync keeps it rather than
    record a smaller one (Ruling 116 M1)."""
    db.add(FxRate(day=TODAY, currency="USD", per_eur=Decimal("1.25")))
    await db.flush()
    fake_exchange.balances = balances(
        ZEUR="100.5", XXBT="0.1", ZUSD="50", EUR_M="10", ZGBP="7", EUR_HOLD="2"
    )
    account = await _connect(db, keys, svc, pricing, household)

    assert account.currency == "EUR"
    (cash,) = (
        await db.execute(select(AccountBalance).where(AccountBalance.account_id == account.id))
    ).scalars()
    # 100.5 + 10 + 2 euros, and 50 dollars at 1.25 a euro; the pounds have no rate.
    assert (cash.amount, cash.currency) == (Decimal("152.5000"), "EUR")
    assert (cash.source, cash.balance_type) == ("provider", "provider")
    assert account.last_sync_status == "error"
    assert account.last_sync_error is not None and "GBP" in account.last_sync_error
    assert account.last_synced_at is not None
    # Cash is never in the worth.
    found = await valuation.positions(db, household.id, None, TODAY)
    assert [p.instrument_id for p in found.lines] == [
        (await db.execute(select(Instrument.id).where(Instrument.symbol == "BTC"))).scalar_one()
    ]

    # Home's Cash available and the Accounts tab read GET /accounts: it lists the Kraken
    # account with its cash, like any other account's balance.
    rows = {r.account.id: r for r in await banking.list_accounts(db, household.id)}
    row = rows[account.id]
    assert row.account.kind == "exchange" and row.balance is not None
    assert row.balance.amount == Decimal("152.5000")

    # The pounds get a rate: the next sync counts them, and an unchanged figure adds no row.
    db.add(FxRate(day=TODAY, currency="GBP", per_eur=Decimal("0.875")))
    await db.flush()
    await _apply(db, svc, pricing, account, ZEUR="100.5", ZUSD="50", ZGBP="7", EUR_M="10")
    await _apply(db, svc, pricing, account, ZEUR="100.5", ZUSD="50", ZGBP="7", EUR_M="10")
    amounts = [
        b.amount
        for b in (
            await db.execute(
                select(AccountBalance)
                .where(AccountBalance.account_id == account.id)
                .order_by(AccountBalance.captured_at)
            )
        ).scalars()
    ]
    assert amounts == [Decimal("152.5000"), Decimal("158.5000")]

    # Francs with no rate: the cash it can't count isn't recorded as a drop; the status says
    # why the figure is the last full one.
    result = await _apply(db, svc, pricing, account, ZEUR="90", ZCHF="5")
    assert result.unrated == ["CHF"]
    latest = (
        await db.execute(
            select(AccountBalance.amount)
            .where(AccountBalance.account_id == account.id)
            .order_by(AccountBalance.captured_at.desc(), AccountBalance.id.desc())
            .limit(1)
        )
    ).scalar_one()
    assert latest == Decimal("158.5000")

    # An old zero balance Kraken still lists needs no rate: the figure is whole and recorded.
    result = await _apply(db, svc, pricing, account, ZEUR="95", ZCHF="0.0000")
    assert result.unrated == []
    latest = (
        await db.execute(
            select(AccountBalance.amount)
            .where(AccountBalance.account_id == account.id)
            .order_by(AccountBalance.captured_at.desc(), AccountBalance.id.desc())
            .limit(1)
        )
    ).scalar_one()
    assert latest == Decimal("95.0000")


async def test_with_no_fiat_the_account_is_in_the_base_currency(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    fake_exchange.balances = balances(XXBT="0.1")
    account = await _connect(db, keys, svc, pricing, household)
    assert account.currency == household.base_currency == "EUR"
    assert account.last_sync_status == "ok" and account.last_sync_error is None


async def test_the_accounts_currency_is_the_households_when_kraken_lists_it(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    """Ruling 113: the base currency when Kraken lists it at all (a leftover zero first in
    Kraken's list never decides), else the fiat worth most today, else the base currency."""
    db.add_all(
        [
            FxRate(day=TODAY, currency="USD", per_eur=Decimal("1.25")),
            FxRate(day=TODAY, currency="GBP", per_eur=Decimal("0.875")),
        ]
    )
    await db.flush()
    cases = [
        # Euros listed, even at zero and after dollars: euros.
        (balances(ZUSD="500", ZEUR="0.0000", XXBT="0.1"), "EUR"),
        (balances(ZUSD="0", EUR_HOLD="1"), "EUR"),
        # No euros: the fiat worth most in euros (40 € of dollars against 80 € of pounds).
        (balances(ZUSD="50", ZGBP="70"), "GBP"),
        (balances(ZGBP="0", ZUSD="50"), "USD"),
        # One with no rate is never ranked above one with a rate.
        (balances(ZCHF="900", ZUSD="1"), "USD"),
        # Only one held: that one, rate or not.
        (balances(ZCHF="9", ZUSD="0"), "CHF"),
        # Only zeros: the base currency.
        (balances(ZUSD="0", ZGBP="0", XXBT="0.1"), "EUR"),
    ]
    for n, (held, expected) in enumerate(cases):
        fake_exchange.balances = held
        connected = await exchange.connect(
            db,
            keys,
            ACTOR,
            household.id,
            display_name=f"Kraken {n}",
            key=SecretStr(f"{KEY}{n}"),
            secret=SecretStr(SECRET),
            another=True,
        )
        account = await banking.get_account(db, connected.account_id, household.id)
        assert account.currency == expected, (held, account.currency)


async def test_an_unknown_code_is_a_visible_unpriced_line_not_dropped(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    fake_exchange.balances = balances(XXBT="0.1", QZQZ_S="42")
    account = await _connect(db, keys, svc, pricing, household)

    assert await _holdings(db, account) == {"BTC": Decimal("0.1"), "QZQZ": Decimal("42")}
    unknown = (await db.execute(select(Instrument).where(Instrument.symbol == "QZQZ"))).scalar_one()
    assert (unknown.kind, unknown.name, unknown.exchange, unknown.coingecko_id) == (
        "other",
        "QZQZ",
        "Kraken",
        None,
    )
    found = await valuation.positions(db, household.id, None, TODAY)
    line = next(p for p in found.lines if p.instrument_id == unknown.id)
    # Listed, with its units, and no price: never a silent zero.
    assert line.units == Decimal("42") and line.price is None and line.value is None
    # Counted as left out, as bitcoin is until its first price.
    assert found.total.missing == 2

    result = await _apply(db, svc, pricing, account, XXBT="0.1", QZQZ_S="42")
    assert result.unknown == ["QZQZ"] and result.entries == 0


async def test_a_coin_coingecko_cant_be_asked_about_waits_for_the_next_sync(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
    fake_pricing: FakePricing,
) -> None:
    """Never turned into an unknown line for good because CoinGecko was down once."""
    fake_exchange.balances = balances(ZEUR="1")
    account = await _connect(db, keys, svc, pricing, household)

    async def down(query: str) -> list[Listing]:
        raise PriceUnavailable("CoinGecko did not answer")

    fake_pricing.coingecko.search = down  # type: ignore[method-assign]
    result = await _apply(db, svc, pricing, account, ZEUR="1", XETH="2")
    assert result.pending == ["ETH"] and result.entries == 0
    assert result.problem is not None and "ETH" in result.problem
    assert await _holdings(db, account) == {}
    assert (await db.execute(select(func.count()).select_from(Instrument))).scalar_one() == 0


async def test_the_households_own_coin_is_used_without_asking(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    """A coin the household already holds elsewhere (a hardware wallet) is the same
    instrument, so its line sums both, and CoinGecko isn't asked (Ruling 97)."""
    own = Instrument(
        household_id=household.id,
        kind="crypto",
        name="Bitcoin",
        symbol="BTC",
        exchange="CoinGecko",
        currency="EUR",
        coingecko_id="bitcoin",
    )
    db.add(own)
    await db.flush()
    fake_exchange.balances = balances(XXBT="0.2")
    account = await _connect(db, keys, svc, pricing, household)

    (holding,) = (
        await db.execute(select(Holding).where(Holding.account_id == account.id))
    ).scalars()
    assert holding.instrument_id == own.id
    assert not [c for c in pricing.coingecko.calls if c.startswith("search:")]  # type: ignore[attr-defined]


async def test_a_sync_writes_the_difference_as_one_entry_and_nothing_when_unchanged(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(valuation, "today", lambda: date(2026, 10, 20))
    fake_exchange.balances = balances(XXBT="1", XETH="2")
    account = await _connect(db, keys, svc, pricing, household)
    monkeypatch.setattr(valuation, "today", lambda: TODAY)

    unchanged = await _apply(db, svc, pricing, account, XXBT="1", XETH="2")
    assert unchanged.entries == 0
    assert len(await _entries(db, account)) == 2

    # More bitcoin, a little less ether: one entry each, dated the sync day.
    moved = await _apply(db, svc, pricing, account, XXBT="1.5", XETH="1.75", XBT_M="0.1")
    assert moved.entries == 2
    assert await _entries(db, account) == [
        ("BTC", "opening", Decimal("1")),
        ("ETH", "opening", Decimal("2")),
        ("BTC", "adjust", Decimal("0.6")),
        ("ETH", "adjust", Decimal("-0.25")),
    ]
    days = set((await db.execute(select(LedgerEntry.day))).scalars())
    assert days == {date(2026, 10, 20), TODAY}

    # Kraken stops reporting ether: taken to zero, once.
    gone = await _apply(db, svc, pricing, account, XXBT="1.6")
    assert gone.entries == 1
    assert await _holdings(db, account) == {"BTC": Decimal("1.6"), "ETH": Decimal("0")}
    assert (await _apply(db, svc, pricing, account, XXBT="1.6")).entries == 0
    # The ledger's audit: one row per sync that wrote, by the system.
    audits = list(
        (
            await db.execute(
                select(AuditLog).where(AuditLog.action == "investments.exchange_synced")
            )
        ).scalars()
    )
    assert len(audits) == 3 and all(a.actor_user_id is None for a in audits)


async def test_a_kraken_buy_counts_as_put_in_not_market(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Coins bought at Kraken arrive as a sync's difference: "Last 30 days" counts them as
    added at that day's price, so only the price move is the market's."""
    monkeypatch.setattr(valuation, "today", lambda: date(2026, 9, 20))
    fake_exchange.balances = balances(XXBT="1")
    account = await _connect(db, keys, svc, pricing, household)
    btc = (await db.execute(select(Instrument).where(Instrument.symbol == "BTC"))).scalar_one()
    db.add_all(
        [
            Price(
                instrument_id=btc.id,
                as_of=datetime(2026, 9, 20, 23, 59, tzinfo=UTC),
                day=date(2026, 9, 20),
                price=Decimal("20000"),
                currency="EUR",
                provider="coingecko",
                is_close=True,
            ),
            Price(
                instrument_id=btc.id,
                as_of=datetime(2026, 10, 23, 15, 0, tzinfo=UTC),
                day=TODAY,
                price=Decimal("30000"),
                currency="EUR",
                provider="coingecko",
                is_close=False,
            ),
        ]
    )
    await db.flush()
    base = date(2026, 9, 23)
    await valuation.write_snapshots(db, household.id, base, base)
    monkeypatch.setattr(valuation, "today", lambda: TODAY)

    await _apply(db, svc, pricing, account, XXBT="1.5")

    change = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert change is not None and change.base_day == base
    # 1.5 BTC at 30,000 against 1 at 20,000; the half bought today is money put in.
    assert change.change == Decimal("25000.0000")
    assert change.added == Decimal("15000.0000")
    assert change.pct == Decimal("28.57")


async def test_a_kraken_account_in_a_childs_name_is_that_childs(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> None:
    """Its entries take the account's owner: the child's figures, never the household's."""
    child = HouseholdChild(household_id=household.id, name="Kid")
    db.add(child)
    await db.flush()
    fake_exchange.balances = balances(XXBT="0.5")
    account = await _connect(db, keys, svc, pricing, household)
    account.owner_child_id = child.id
    await db.flush()
    await _apply(db, svc, pricing, account, XXBT="0.75")

    assert set((await db.execute(select(LedgerEntry.owner_child_id))).scalars()) == {None}
    theirs = await valuation.positions(db, household.id, child.id, TODAY)
    assert [p.units for p in theirs.lines] == [Decimal("0.75")]
    ours = await valuation.positions(db, household.id, None, TODAY)
    assert ours.lines == []


# Nothing is written into a Kraken account by hand (Ruling 94)


@pytest.fixture
async def kraken(
    household: Household,
    db: AsyncSession,
    keys: DataKeyProvider,
    svc: SettingsService,
    pricing: Pricing,
    fake_exchange: FakeExchange,
) -> Account:
    fake_exchange.balances = balances(ZEUR="50", XXBT="0.5")
    return await _connect(db, keys, svc, pricing, household)


async def _btc(db: AsyncSession) -> Instrument:
    return (await db.execute(select(Instrument).where(Instrument.symbol == "BTC"))).scalar_one()


async def test_buys_sales_and_unit_edits_into_a_kraken_account_are_refused(
    household: Household, db: AsyncSession, kraken: Account
) -> None:
    btc = await _btc(db)
    for entry in (
        EntryIn(
            account_id=kraken.id,
            instrument_id=btc.id,
            day=TODAY,
            type="buy",
            units=Decimal("0.1"),
            price=Decimal("30000"),
        ),
        EntryIn(
            account_id=kraken.id, instrument_id=btc.id, day=TODAY, type="sell", units=Decimal("0.1")
        ),
        EntryIn(
            account_id=kraken.id,
            instrument_id=btc.id,
            day=TODAY,
            type="adjust",
            units=Decimal("-0.1"),
        ),
    ):
        with pytest.raises(Conflict) as caught:
            await ledger.record(db, ACTOR, household.id, entry)
        assert caught.value.detail == "Kraken's units come from Kraken"
        with pytest.raises(Conflict):
            await ledger.preview(db, household.id, entry)


async def test_a_kraken_entry_cant_be_deleted_undone_or_restored(
    household: Household, db: AsyncSession, kraken: Account
) -> None:
    (entry,) = (await db.execute(select(LedgerEntry))).scalars()
    with pytest.raises(Conflict) as deleted:
        await ledger.delete_entry(db, ACTOR, household.id, entry.id)
    assert deleted.value.detail == "Kraken's units come from Kraken"
    with pytest.raises(Conflict):
        await ledger.undo_save(db, ACTOR, household.id, [entry.id])
    holding = await db.get(Holding, entry.holding_id)
    assert holding is not None
    fields: dict[str, Any] = {
        "id": uuid.uuid4(),
        "holding_id": holding.id,
        "account_id": kraken.id,
        "instrument_id": holding.instrument_id,
        "owner_child_id": None,
        "day": TODAY,
        "type": "adjust",
        "units": Decimal("1"),
        "price": None,
        "fees": None,
        "cash_amount": None,
        "cash_currency": None,
        "source": "kraken",
        "external_id": None,
        "note": None,
    }
    # No undo ever carries a Kraken entry (none is deleted): its source is refused outright,
    # never taken from the client (Ruling 103).
    with pytest.raises(ValidationError):
        DeletedEntry(**fields)
    payload = DeletedEntry(**{**fields, "source": "manual"})
    with pytest.raises(Conflict) as restored:
        await ledger.restore_entry(db, ACTOR, household.id, payload)
    assert restored.value.detail == "Kraken's units come from Kraken"
    assert (await db.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 1


async def test_an_import_cant_go_into_a_kraken_account(
    household: Household, db: AsyncSession, kraken: Account
) -> None:
    with pytest.raises(Conflict) as caught:
        await ledger.import_account(db, household.id, kraken.id)
    assert caught.value.detail == "Kraken's units come from Kraken"
    with pytest.raises(Conflict):
        await ledger.record_import(db, ACTOR, household.id, kraken.id, [], source="import_xtb")


async def test_kraken_cash_is_never_set_or_moved_by_hand(
    household: Household, db: AsyncSession, kraken: Account
) -> None:
    """Its cash is Kraken's: no balance set by hand, no buy's or transfer's cash moved, and the
    plan never adds a matched transfer to it (`carries_broker_cash`)."""
    with pytest.raises(Conflict) as caught:
        await banking.set_manual_balance(db, ACTOR, kraken.id, household.id, Decimal("1"))
    assert caught.value.detail == "Kraken's cash comes from Kraken"
    with pytest.raises(Conflict):
        await banking.adjust_manual_balance(
            db, None, kraken.id, household.id, Decimal("1"), reason="plan.balance_recorded"
        )
    assert not await service.carries_broker_cash(db, kraken.id, household.id)
    # And a Kraken sync records only an exchange account's balance.
    broker = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("0"),
    )
    with pytest.raises(Conflict):
        await banking.record_provider_balance(db, broker.id, household.id, Decimal("1"))
    with pytest.raises(Conflict):
        await ledger.record_exchange(db, household.id, broker.id, [])


async def test_deleting_a_kraken_account_removes_its_entries_and_key_and_queues_the_recompute(
    household: Household, db: AsyncSession, kraken: Account
) -> None:
    db.add(
        ValuationSnapshot(
            household_id=household.id,
            day=TODAY,
            value=Decimal("1"),
            currency="EUR",
            added=Decimal("0"),
            by_kind={},
            missing=0,
        )
    )
    await db.flush()
    preview = dict((await banking.account_deletion(db, kraken.id, household.id)).items)
    assert preview["holdings"] == 1 and preview["investment_entries"] == 1

    await banking.delete_account(db, ACTOR, kraken.id, household.id, confirm_name="Kraken")

    for model in (LedgerEntry, Holding, ExchangeConnection):
        assert (await db.execute(select(func.count()).select_from(model))).scalar_one() == 0
    runs = [r.payload for r in (await db.execute(select(JobRun))).scalars()]
    assert {"from": TODAY.isoformat()} in runs


# The routes


@asynccontextmanager
async def _committed(app: FastAPI) -> AsyncIterator[AsyncSession]:
    async with app.state.session_factory() as s:
        yield s
        await s.commit()


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


async def _post_connect(
    client: httpx.AsyncClient, *, key: str = KEY, name: str = "Kraken", another: bool = False
) -> httpx.Response:
    body: dict[str, object] = {"display_name": name, "key": key, "secret": SECRET}
    if another:
        body["another"] = True
    return await client.post(f"{BASE}/kraken", headers=await _csrf(client), json=body)


async def test_a_key_without_query_funds_is_refused_with_the_next_step(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.error = ExchangePermissionError("The key may not query funds")
    r = await _post_connect(logged_in)
    assert r.status_code == 409
    assert "Funds › Query" in r.json()["detail"] and "tick" in r.json()["detail"]
    # Each refusal says whether the key is worth keeping (the page clears a useless one).
    assert r.json()["reason"] == "no_query_funds"

    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    r = await _post_connect(logged_in)
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "Kraken refused the key. Create a key with only Funds › Query ticked and paste both "
        "parts again."
    )
    assert r.json()["reason"] == "key_refused"

    fake_exchange.error = ExchangeRateLimited(datetime(2026, 10, 23, 14, 5, tzinfo=UTC))
    r = await _post_connect(logged_in)
    assert r.status_code == 409
    assert "14:05" in r.json()["detail"] and r.json()["retry_at"].startswith("2026-10-23T14:05")
    assert r.json()["reason"] == "rate_limited"

    fake_exchange.error = ExchangeUnavailable("Kraken did not answer")
    r = await _post_connect(logged_in)
    assert r.status_code == 409 and "try again" in r.json()["detail"]
    assert r.json()["reason"] == "unavailable"

    # Nothing was stored for any of them.
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(Account))).scalar_one() == 0
        count = (await s.execute(select(func.count()).select_from(ExchangeConnection))).scalar_one()
        assert count == 0


async def test_the_key_and_secret_are_stored_encrypted_and_never_returned_or_logged(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    fake_exchange.balances = balances(ZEUR="10", XXBT="0.25")

    r = await _post_connect(logged_in)
    assert r.status_code == 201, r.text
    body = r.json()["account"]
    assert body["kind"] == "exchange" and body["provider_name"] == "Kraken"
    assert body["connection_status"] == "active"
    assert fake_exchange.keys == [(KEY, SECRET)]
    account_id = uuid.UUID(body["id"])

    # The first sync, as queued, and a key refused later: neither logs it either.
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, r.json()["sync_run"]["payload"])
    synced = (await logged_in.get("/api/v1/accounts")).json()[0]
    assert synced["balance"]["amount"] == "10.0000"
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)})
    refused = await _post_connect(logged_in, key=KEY + "x", name="Again")
    assert refused.status_code == 409

    async with _committed(app) as s:
        connection = (await s.execute(select(ExchangeConnection))).scalar_one()
        audits = list((await s.execute(select(AuditLog))).scalars())
        data_key = await app.state.data_keys.get(s)
    for blob, plain, part in (
        (connection.key_encrypted, KEY, "key"),
        (connection.secret_encrypted, SECRET, "secret"),
    ):
        assert plain.encode() not in blob
        aad = b"exchange.kraken:" + account_id.bytes + b":" + part.encode()
        assert exchange.aad(account_id, part) == aad
        assert crypto.decrypt(data_key, blob, aad).decode() == plain
        # Bound to its row and column (Ruling 116 M4): not the bare label, not the other
        # column's, not another account's.
        other_part = "secret" if part == "key" else "key"
        for wrong in (
            b"exchange.kraken",
            exchange.aad(account_id, other_part),
            exchange.aad(uuid.uuid4(), part),
            b"bank_connection:session_id",
        ):
            with pytest.raises(crypto.DecryptionError):
                crypto.decrypt(data_key, blob, wrong)

    # Never sent back: not by the connect, the accounts list, the overview or the jobs list.
    seen = [r.text, refused.text]
    for path in ("/api/v1/accounts", f"{BASE}/overview", "/api/v1/jobs"):
        seen.append((await logged_in.get(path)).text)
    runs = (await logged_in.get("/api/v1/jobs/investments.kraken_sync/runs")).text
    seen.append(runs)
    for text in [*seen, caplog.text, *(str(a.metadata_) for a in audits)]:
        assert KEY not in text and SECRET not in text
        assert KEY[:12] not in text
    # The capture works: the connect's own lines are there.
    assert "kraken key refused" in caplog.text


async def test_the_api_documents_no_example_and_hides_both_values(
    logged_in: httpx.AsyncClient,
) -> None:
    schema = (await logged_in.get("/openapi.json")).json()
    connect = schema["components"]["schemas"]["KrakenConnectIn"]
    for field in ("key", "secret"):
        prop = connect["properties"][field]
        assert prop.get("format") == "password" and prop.get("writeOnly") is True
        assert "example" not in prop and "examples" not in prop
    assert "examples" not in str(schema["paths"]["/investments/kraken"])


async def test_the_same_key_twice_is_refused(
    logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    assert (await _post_connect(logged_in)).status_code == 201
    r = await _post_connect(logged_in, name="Kraken again")
    assert r.status_code == 409 and "count twice" in r.json()["detail"]
    # Refused before Kraken was asked again.
    assert fake_exchange.calls == 1


async def test_disconnect_forgets_the_key_only(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(ZEUR="10", XXBT="0.25")
    connected = (await _post_connect(logged_in)).json()
    account_id = connected["account"]["id"]
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, connected["sync_run"]["payload"])

    r = await logged_in.delete(f"{BASE}/kraken/{account_id}", headers=await _csrf(logged_in))
    assert r.status_code == 204
    # Shown as a disconnected link, as a bank's revoked one is (Ruling 104 B1).
    (listed,) = (await logged_in.get("/api/v1/accounts")).json()
    assert listed["connection_status"] == "revoked"
    async with _committed(app) as s:
        count = (await s.execute(select(func.count()).select_from(ExchangeConnection))).scalar_one()
        assert count == 0
        assert (await s.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 1
        assert await s.get(Account, uuid.UUID(account_id)) is not None
    overview = (await logged_in.get(f"{BASE}/overview")).json()
    assert [(e["account_id"], e["connected"]) for e in overview["exchanges"]] == [
        (account_id, False)
    ]
    # No longer synced: Sync all leaves it out.
    synced = await logged_in.post("/api/v1/accounts/sync", headers=await _csrf(logged_in))
    assert synced.json()["runs"] == []
    # Another household's, or not a Kraken account: not found.
    r = await logged_in.delete(f"{BASE}/kraken/{uuid.uuid4()}", headers=await _csrf(logged_in))
    assert r.status_code == 404


async def test_the_kraken_routes_need_a_session_and_the_csrf_token(
    app: FastAPI, household: Household, fake_exchange: FakeExchange
) -> None:
    body = {"display_name": "Kraken", "key": KEY, "secret": SECRET}
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as anon:
        assert (await anon.post(f"{BASE}/kraken", json=body)).status_code == 401
        assert (await anon.delete(f"{BASE}/kraken/{uuid.uuid4()}")).status_code == 401
    assert fake_exchange.calls == 0


async def test_the_kraken_routes_need_the_csrf_token(
    logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    body = {"display_name": "Kraken", "key": KEY, "secret": SECRET}
    assert (await logged_in.post(f"{BASE}/kraken", json=body)).status_code == 403
    assert (await logged_in.delete(f"{BASE}/kraken/{uuid.uuid4()}")).status_code == 403
    assert fake_exchange.calls == 0


async def test_connecting_kraken_is_rate_limited_per_client(
    logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    statuses = [(await _post_connect(logged_in)).status_code for _ in range(11)]
    assert statuses[:10] == [409] * 10
    assert statuses[10] == 429
    assert fake_exchange.calls == 10


async def test_refresh_prices_queues_each_kraken_sync_too(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """The Investments ↻ refreshes Kraken with the prices, within the same five minutes
    (Ruling 96)."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = (await _post_connect(logged_in)).json()["account"]["id"]

    r = await logged_in.post(f"{BASE}/prices/refresh", headers=await _csrf(logged_in))
    assert r.status_code == 202, r.text
    body = r.json()
    assert body["job_name"] == "investments.refresh_prices"
    ((run,),) = [[x for x in body["exchange_runs"] if x["account_id"] == account_id]]
    assert run["run"]["job_name"] == "investments.kraken_sync"
    assert run["run"]["payload"] == {"account_id": account_id}

    again = await logged_in.post(f"{BASE}/prices/refresh", headers=await _csrf(logged_in))
    assert again.json()["exchange_runs"] == body["exchange_runs"]
    async with _committed(app) as s:
        queued = (
            await s.execute(
                select(func.count())
                .select_from(JobRun)
                .where(JobRun.job_name == "investments.kraken_sync")
            )
        ).scalar_one()
    assert queued == 1


async def test_the_sync_job_records_how_it_went_on_the_account(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(ZEUR="10", XXBT="0.25")
    account_id = uuid.UUID((await _post_connect(logged_in)).json()["account"]["id"])
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)

    fake_exchange.balances = balances(ZEUR="12", XXBT="0.5")
    out = await exchange_jobs.kraken_sync(ctx, {})
    assert out["synced"] == 1 and out["by_status"] == {"ok": 1}
    async with _committed(app) as s:
        account = await s.get(Account, account_id)
        assert account is not None and account.last_sync_status == "ok"
        synced_at = account.last_synced_at
        units = (await s.execute(select(func.sum(LedgerEntry.units)))).scalar_one()
    assert Decimal(units) == Decimal("0.5")

    # A key revoked since: the account waits for a new key, and its figures keep their time.
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    out = await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)})
    assert out["by_status"] == {"credentials": 1}
    # As bank sync's run says it, for the page following it (Ruling 104 B2).
    assert out["failures"] == [{"account_id": str(account_id), "status": "credentials"}]
    async with _committed(app) as s:
        account = await s.get(Account, account_id)
        connection = (await s.execute(select(ExchangeConnection))).scalar_one()
    assert account is not None
    assert (account.last_sync_status, account.last_synced_at) == ("credentials", synced_at)
    assert account.last_sync_error is not None and "Funds › Query" in account.last_sync_error
    assert (connection.status, connection.last_error) == ("failed", account.last_sync_error)

    (listed,) = (await logged_in.get("/api/v1/accounts")).json()
    assert listed["connection_status"] == "failed"

    # Refused, it isn't asked again (Ruling 103 M2): not by the job, Sync all or the ↻.
    calls = fake_exchange.calls
    fake_exchange.error = None
    assert (await exchange_jobs.kraken_sync(ctx, {}))["synced"] == 0
    assert (await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)}))["synced"] == 0
    synced = await logged_in.post("/api/v1/accounts/sync", headers=await _csrf(logged_in))
    assert synced.json()["runs"] == []
    refreshed = await logged_in.post(f"{BASE}/prices/refresh", headers=await _csrf(logged_in))
    assert refreshed.json()["exchange_runs"] == []
    assert fake_exchange.calls == calls

    # A new key on the same account: its sync runs again.
    replaced = await logged_in.put(
        f"{BASE}/kraken/{account_id}",
        headers=await _csrf(logged_in),
        json={"key": KEY + "new", "secret": SECRET},
    )
    assert replaced.status_code == 202, replaced.text
    # Kraken busy: rate_limited, and the next good run puts it right.
    fake_exchange.error = ExchangeRateLimited()
    out = await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)})
    assert out["by_status"] == {"rate_limited": 1}
    assert out["failures"] == [{"account_id": str(account_id), "status": "rate_limited"}]
    fake_exchange.error = None
    out = await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)})
    assert out["by_status"] == {"ok": 1} and out["failures"] == []
    async with _committed(app) as s:
        connection = (await s.execute(select(ExchangeConnection))).scalar_one()
    assert connection.status == "active" and connection.last_error is None


async def test_the_sync_job_skips_archived_and_unknown_accounts(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = uuid.UUID((await _post_connect(logged_in)).json()["account"]["id"])
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    async with _committed(app) as s:
        account = await s.get(Account, account_id)
        assert account is not None
        account.archived_at = datetime.now(UTC)
    calls = fake_exchange.calls
    assert (await exchange_jobs.kraken_sync(ctx, {}))["synced"] == 0
    assert (await exchange_jobs.kraken_sync(ctx, {"account_id": str(uuid.uuid4())}))["synced"] == 0
    assert fake_exchange.calls == calls
    with pytest.raises(ValueError):
        await exchange_jobs.kraken_sync(ctx, {"account_id": "not-an-id"})


async def test_disconnecting_what_isnt_a_kraken_account_is_not_found(
    household: Household, db: AsyncSession
) -> None:
    """Not a Kraken account, or no account of this household's: the same answer."""
    cash = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Cash",
        manual_kind="cash",
        currency="EUR",
        amount=Decimal("0"),
    )
    for account_id in (cash.id, uuid.uuid4()):
        with pytest.raises(NotFound):
            await exchange.disconnect(db, ACTOR, household.id, account_id)


# Replacing a key on the same account (Ruling 100), and what the Accounts tab reads (Ruling 104)


async def _put_key(
    client: httpx.AsyncClient, account_id: str, *, key: str, secret: str = SECRET
) -> httpx.Response:
    return await client.put(
        f"{BASE}/kraken/{account_id}",
        headers=await _csrf(client),
        json={"key": key, "secret": secret},
    )


async def _connected(
    app: FastAPI,
    client: httpx.AsyncClient,
    *,
    key: str = KEY,
    name: str = "Kraken",
    another: bool = False,
) -> str:
    """Connect, and run the first sync the connect queued."""
    r = await _post_connect(client, key=key, name=name, another=another)
    assert r.status_code == 201, r.text
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, r.json()["sync_run"]["payload"])
    return str(r.json()["account"]["id"])


async def _blobs(app: FastAPI) -> list[tuple[bytes, bytes, str]]:
    async with _committed(app) as s:
        rows = await s.execute(
            select(
                ExchangeConnection.key_encrypted,
                ExchangeConnection.secret_encrypted,
                ExchangeConnection.status,
            ).order_by(ExchangeConnection.created_at)
        )
        return [(k, sec, st) for k, sec, st in rows.tuples()]


async def test_connect_queues_the_first_sync_instead_of_running_it(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """The key is proven and the account created in the request; its coins are resolved by
    the queued `investments.kraken_sync` (Ruling 103 M8), whose run the page follows."""
    fake_exchange.balances = balances(ZUSD="3", XXBT="0.25")
    r = await _post_connect(logged_in)
    assert r.status_code == 201, r.text
    body = r.json()
    account_id = body["account"]["id"]
    assert body["account"]["currency"] == "USD"
    assert body["account"]["balance"] is None
    assert body["sync_run"]["job_name"] == "investments.kraken_sync"
    assert body["sync_run"]["status"] == "queued"
    assert body["sync_run"]["payload"] == {"account_id": account_id}
    assert fake_exchange.calls == 1
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 0


async def test_the_accounts_list_says_how_a_kraken_key_stands(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """`connection_status` as for a bank (Ruling 104 B1): active, failed once Kraken refuses
    the key, revoked once disconnected."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)

    async def status() -> str:
        (listed,) = (await logged_in.get("/api/v1/accounts")).json()
        return str(listed["connection_status"])

    assert await status() == "active"
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, {"account_id": account_id})
    assert await status() == "failed"
    await logged_in.delete(f"{BASE}/kraken/{account_id}", headers=await _csrf(logged_in))
    assert await status() == "revoked"


async def test_replacing_a_refused_key_keeps_the_account_and_syncs_it_again(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    fake_exchange.balances = balances(ZEUR="10", XXBT="0.25")
    account_id = await _connected(app, logged_in)
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, {"account_id": account_id})
    ((old_key, old_secret, _),) = await _blobs(app)

    fake_exchange.error = None
    new_key, new_secret = KEY + "rotated", base64.b64encode(b"another invented secret").decode()
    r = await _put_key(logged_in, account_id, key=new_key, secret=new_secret)
    assert r.status_code == 202, r.text
    assert r.json()["job_name"] == "investments.kraken_sync"
    assert r.json()["payload"] == {"account_id": account_id}
    assert fake_exchange.keys[-1] == (new_key, new_secret)

    ((key_blob, secret_blob, state),) = await _blobs(app)
    assert state == "active" and (key_blob, secret_blob) != (old_key, old_secret)
    async with _committed(app) as s:
        data_key = await app.state.data_keys.get(s)
        account = await s.get(Account, uuid.UUID(account_id))
        assert account is not None
        assert (account.last_sync_status, account.last_sync_error) == (None, None)
    uid = uuid.UUID(account_id)
    assert crypto.decrypt(data_key, key_blob, exchange.aad(uid, "key")).decode() == new_key
    assert crypto.decrypt(data_key, secret_blob, exchange.aad(uid, "secret")).decode() == new_secret
    # The same account, holdings and history: the queued sync adds to its ledger.
    fake_exchange.balances = balances(ZEUR="10", XXBT="0.5")
    await exchange_jobs.kraken_sync(ctx, r.json()["payload"])
    async with _committed(app) as s:
        rows = list((await s.execute(select(LedgerEntry.type).order_by(LedgerEntry.day))).scalars())
        assert sorted(rows) == ["adjust", "opening"]
        assert (await s.execute(select(func.count()).select_from(Account))).scalar_one() == 1
        audits = list((await s.execute(select(AuditLog))).scalars())
    assert any(a.action == "investments.exchange_key_replaced" for a in audits)
    # Never sent back, never logged.
    for text in (r.text, caplog.text, *(str(a.metadata_) for a in audits)):
        for value in (new_key, new_secret, KEY, SECRET):
            assert value not in text


async def test_a_refused_replacement_leaves_the_old_key_and_status(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    before = await _blobs(app)
    (listed_before,) = (await logged_in.get("/api/v1/accounts")).json()

    fake_exchange.error = ExchangePermissionError("The key may not query funds")
    r = await _put_key(logged_in, account_id, key=KEY + "weak")
    assert r.status_code == 409
    # Ruling 104 B4: a permission edit keeps the same key, so the next step is Connect again.
    assert r.json()["detail"] == (
        "This key can't query funds: tick Funds › Query for it on Kraken (and nothing else), "
        "then Connect again."
    )
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    assert (await _put_key(logged_in, account_id, key=KEY + "bad")).status_code == 409

    assert await _blobs(app) == before
    (listed_after,) = (await logged_in.get("/api/v1/accounts")).json()
    assert listed_after == listed_before


async def test_a_disconnected_kraken_account_connects_again_with_its_history(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """Ruling 104 B3: Replace key on a disconnected account stores the key again on it."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    await logged_in.delete(f"{BASE}/kraken/{account_id}", headers=await _csrf(logged_in))
    assert await _blobs(app) == []

    r = await _put_key(logged_in, account_id, key=KEY)
    assert r.status_code == 202, r.text
    ((_, _, state),) = await _blobs(app)
    assert state == "active"
    (listed,) = (await logged_in.get("/api/v1/accounts")).json()
    assert (listed["id"], listed["connection_status"]) == (account_id, "active")
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 1


async def test_a_key_another_kraken_account_has_is_refused_with_the_next_step(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """Ruling 104 B5: its own key or another key holding exactly its coins."""
    fake_exchange.balances = balances(XXBT="0.25")
    first = await _connected(app, logged_in, key=KEY, name="Main Kraken")
    fake_exchange.balances = balances(XETH="2")
    second = await _connected(app, logged_in, key=KEY + "2", name="Second Kraken", another=True)
    calls = fake_exchange.calls
    expected = (
        "This key belongs to Main Kraken, connected already. Use a key from this Kraken account."
    )

    r = await _put_key(logged_in, second, key=KEY)
    assert (r.status_code, r.json()["detail"]) == (409, expected)
    assert r.json()["reason"] == "taken"  # of no use here: the page clears it
    assert fake_exchange.calls == calls  # refused before Kraken was asked

    # Another key whose coins are exactly Main Kraken's: the same Kraken account.
    fake_exchange.balances = balances(XXBT="0.25", ZEUR="5")
    r = await _put_key(logged_in, second, key=KEY + "3")
    assert (r.status_code, r.json()["detail"]) == (409, expected)
    # On connect too, even said to be another Kraken account: an exact match stays refused.
    r = await _post_connect(logged_in, key=KEY + "4", name="Third", another=True)
    assert r.status_code == 409 and "Main Kraken" in r.json()["detail"]
    # Its own key again is fine: re-proved, and its sync queued.
    fake_exchange.balances = balances(XXBT="0.25")
    assert (await _put_key(logged_in, first, key=KEY)).status_code == 202


async def test_replacing_a_key_is_guarded_and_rate_limited_with_connect(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    body = {"key": KEY, "secret": SECRET}
    assert (await logged_in.put(f"{BASE}/kraken/{account_id}", json=body)).status_code == 403
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as anon:
        assert (await anon.put(f"{BASE}/kraken/{account_id}", json=body)).status_code == 401
    # Not a Kraken account of this household's: not found.
    assert (await _put_key(logged_in, str(uuid.uuid4()), key=KEY)).status_code == 404
    # One budget with connect: 10 an hour per client, counted before the session and CSRF
    # checks. The connect and the four tries above took four.
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    statuses = [(await _put_key(logged_in, account_id, key=KEY)).status_code for _ in range(7)]
    assert statuses[:6] == [409] * 6 and statuses[6] == 429


async def test_a_crossed_nonce_waits_for_the_next_sync(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    fake_exchange.error = ExchangeNonceRejected("Kraken refused the request's nonce")
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    out = await exchange_jobs.kraken_sync(ctx, {"account_id": account_id})
    assert out["by_status"] == {"rate_limited": 1}
    (listed,) = (await logged_in.get("/api/v1/accounts")).json()
    assert (
        listed["last_sync_error"] == "Kraken refused the request's timing: try again in a minute."
    )
    assert listed["connection_status"] == "active"


async def test_one_sync_of_an_account_at_a_time(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """A second sync of the account waits for the first's commit, then asks Kraken itself: the
    newest answer is the one written (Ruling 103 M1)."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    calls = fake_exchange.calls
    async with app.state.session_factory() as holder:
        # The lock a sync of this account holds from before Kraken is asked to its commit.
        await exchange._lock_account(holder, uuid.UUID(account_id))
        waiting = asyncio.create_task(exchange_jobs.kraken_sync(ctx, {"account_id": account_id}))
        await asyncio.sleep(0.5)
        assert not waiting.done() and fake_exchange.calls == calls
        fake_exchange.balances = balances(XXBT="0.75")
        await holder.commit()
    out = await asyncio.wait_for(waiting, 10)
    assert out["by_status"] == {"ok": 1} and fake_exchange.calls == calls + 1
    async with _committed(app) as s:
        total = (await s.execute(select(func.sum(LedgerEntry.units)))).scalar_one()
    assert Decimal(total) == Decimal("0.75")


async def test_a_sync_that_fails_midway_writes_nothing_and_the_others_still_sync(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_exchange.balances = balances(ZEUR="1", XXBT="0.25")
    broken = await _connected(app, logged_in, key=KEY, name="Broken")
    fake_exchange.balances = balances(ZEUR="2", XETH="2")
    fine = await _connected(app, logged_in, key=KEY + "2", name="Fine", another=True)
    real = ledger.record_exchange

    async def crash(
        session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID, *a: Any
    ) -> Any:
        if str(account_id) == broken:
            raise RuntimeError("a bug, after the cash was written")
        return await real(session, household_id, account_id, *a)

    monkeypatch.setattr(ledger, "record_exchange", crash)
    fake_exchange.balances = balances(ZEUR="9", XXBT="0.5", XETH="3")
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    out = await exchange_jobs.kraken_sync(ctx, {})
    assert out["by_status"] == {"error": 1, "ok": 1}
    assert out["failures"] == [{"account_id": broken, "status": "error"}]

    async with _committed(app) as s:
        cash = {
            str(a): amount
            for a, amount in (
                await s.execute(
                    select(AccountBalance.account_id, func.max(AccountBalance.amount)).group_by(
                        AccountBalance.account_id
                    )
                )
            ).tuples()
        }
        broken_account = await s.get(Account, uuid.UUID(broken))
        fine_account = await s.get(Account, uuid.UUID(fine))
    # The broken one's cash was rolled back with the rest of its sync; the other synced.
    assert cash == {broken: Decimal("1.0000"), fine: Decimal("9.0000")}
    assert broken_account is not None and broken_account.last_sync_status == "error"
    assert broken_account.last_sync_error == exchange.CRASHED
    assert fine_account is not None and fine_account.last_sync_status == "ok"


# Fix round 3 (Ruling 108)


async def test_replacing_a_key_waits_for_a_sync_in_flight(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """N1: the new key is written under the account's sync lock, so a sync running with the
    old key finishes first and can't mark the new one refused afterwards."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    async with app.state.session_factory() as holder:
        await exchange._lock_account(holder, uuid.UUID(account_id))
        put = asyncio.create_task(_put_key(logged_in, account_id, key=KEY + "new"))
        await asyncio.sleep(0.5)
        assert not put.done()
        # The sync in flight records its refusal of the old key, then lets go.
        await holder.execute(
            update(ExchangeConnection)
            .where(ExchangeConnection.account_id == uuid.UUID(account_id))
            .values(status="failed")
        )
        await holder.commit()
    r = await asyncio.wait_for(put, 10)
    assert r.status_code == 202, r.text
    ((_, _, state),) = await _blobs(app)
    assert state == "active"


async def test_a_replaced_key_gets_a_fresh_sync_unless_one_is_still_waiting(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """N1: a run already running read the old key, so the new key gets its own run; a run still
    queued will read the new key, so it is handed back."""
    fake_exchange.balances = balances(XXBT="0.25")
    first = await _post_connect(logged_in)
    account_id = first.json()["account"]["id"]
    queued_id = first.json()["sync_run"]["id"]

    still_queued = await _put_key(logged_in, account_id, key=KEY)
    assert still_queued.json()["id"] == queued_id
    async with _committed(app) as s:
        run = await s.get(JobRun, uuid.UUID(queued_id))
        assert run is not None
        run.status = "running"
    fresh = await _put_key(logged_in, account_id, key=KEY)
    assert fresh.status_code == 202
    assert fresh.json()["id"] != queued_id and fresh.json()["status"] == "queued"


async def test_connecting_a_disconnected_kraken_account_again_points_to_replace_key(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """N2: its holdings still count, so a second account for the same coins would count them
    twice: Replace key on it connects it again."""
    fake_exchange.balances = balances(XXBT="0.25", ZEUR="3")
    account_id = await _connected(app, logged_in, name="Old Kraken")
    await logged_in.delete(f"{BASE}/kraken/{account_id}", headers=await _csrf(logged_in))

    for key in (KEY, KEY + "other"):
        r = await _post_connect(logged_in, key=key, name="New Kraken")
        assert r.status_code == 409
        assert r.json()["detail"] == (
            "This key belongs to Old Kraken. Use Replace key on it to connect it again."
        )
        # Ruling 110: that account's own key, which the page offers to connect it again with.
        assert r.json()["reason"] == "disconnected_twin"
        assert r.json()["account_id"] == account_id
        assert r.json()["account_name"] == "Old Kraken"
    # Archived, its holdings count all the same.
    async with _committed(app) as s:
        account = await s.get(Account, uuid.UUID(account_id))
        assert account is not None
        account.archived_at = datetime.now(UTC)
    assert (await _post_connect(logged_in, key=KEY, name="New Kraken")).status_code == 409
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(Account))).scalar_one() == 1


async def test_sync_all_names_a_kraken_account_waiting_for_a_new_key(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """N3: skipped with why, as a bank waiting for a reconnect is."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, {"account_id": account_id})

    r = await logged_in.post("/api/v1/accounts/sync", headers=await _csrf(logged_in))
    assert r.status_code == 202, r.text
    assert r.json() == {
        "runs": [],
        "skipped": [{"account_id": account_id, "reason": "replace_key"}],
    }


# The phase's final review (Rulings 112–116)


async def test_a_kraken_account_never_shows_in_expenses_or_takes_entries_by_hand(
    household: Household, db: AsyncSession, kraken: Account
) -> None:
    """Ruling 112: created out of Expenses, no entry added to it by hand, and neither a plan
    role nor the Accounts tab puts it in."""
    from finpanel.modules.banking import transaction_service
    from finpanel.modules.plan import accounts as plan_accounts
    from finpanel.modules.plan.schemas import PlanAccountIn

    assert kraken.in_expenses is False
    with pytest.raises(Conflict) as caught:
        await transaction_service.create_manual(
            db,
            household.id,
            kraken.id,
            transaction_service.ManualFields(
                effective_date=TODAY, amount=Decimal("-12.50"), description="Groceries"
            ),
        )
    assert caught.value.detail == "Kraken's entries come from Kraken"

    # An everyday role turns Expenses on for any other account, never for Kraken's.
    await plan_accounts.set_role(
        db, ACTOR, household.id, kraken.id, PlanAccountIn(role="everyday"), currency="EUR"
    )
    await db.refresh(kraken)
    assert kraken.in_expenses is False
    # Nor does the Accounts tab's switch (which it never shows).
    with pytest.raises(Conflict):
        await banking.update_account(db, ACTOR, kraken.id, household.id, in_expenses=True)
    await db.refresh(kraken)
    assert kraken.in_expenses is False
    # Its name still changes.
    await banking.update_account(db, ACTOR, kraken.id, household.id, display_name="Coins")
    assert kraken.display_name == "Coins"


async def test_a_key_that_may_be_another_accounts_asks_before_making_a_second(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """Ruling 114: with a Kraken account already there (disconnected here) and coins that
    moved since its last sync, the key isn't provably that account's: Connect asks, names it,
    and creates nothing until told it is another Kraken account."""
    fake_exchange.balances = balances(XXBT="0.25", XETH="1")
    old = await _connected(app, logged_in, name="Old Kraken")
    await logged_in.delete(f"{BASE}/kraken/{old}", headers=await _csrf(logged_in))

    # A staking reward since: not exactly its coins any more.
    fake_exchange.balances = balances(XXBT="0.25", XETH="1.002", ZEUR="4")
    for key in (KEY, KEY + "new"):
        r = await _post_connect(logged_in, key=key, name="Kraken")
        assert r.status_code == 409, r.text
        assert r.json()["reason"] == "maybe_same"
        assert r.json()["detail"] == (
            "Is this key for Old Kraken? If so, connect it there: a second account would "
            "count its coins twice."
        )
        assert r.json()["accounts"] == [
            {"account_id": old, "account_name": "Old Kraken", "connected": False}
        ]
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(Account))).scalar_one() == 1

    # It is another Kraken account: created.
    r = await _post_connect(logged_in, key=KEY + "new", name="Kraken", another=True)
    assert r.status_code == 201, r.text
    assert r.json()["account"]["id"] != old


async def test_a_coinless_kraken_account_is_asked_about_too(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """Its cash would count twice in Cash available (Ruling 114, review I3)."""
    fake_exchange.balances = balances(ZEUR="3")
    first = await _connected(app, logged_in, name="Cash Kraken")
    fake_exchange.balances = balances(ZEUR="3")
    r = await _post_connect(logged_in, key=KEY + "2", name="Kraken 2")
    assert (r.status_code, r.json()["reason"]) == (409, "maybe_same")
    assert r.json()["accounts"] == [
        {"account_id": first, "account_name": "Cash Kraken", "connected": True}
    ]


async def test_the_closest_kraken_account_is_named_first(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """The accounts the key may be, closest first: the most coins in common."""
    fake_exchange.balances = balances(XXBT="0.25")
    btc = await _connected(app, logged_in, name="Bitcoin Kraken")
    fake_exchange.balances = balances(XETH="2", DOT="10")
    alts = await _connected(app, logged_in, key=KEY + "2", name="Alt Kraken", another=True)

    fake_exchange.balances = balances(XETH="2.1", DOT="10")
    r = await _post_connect(logged_in, key=KEY + "3", name="Kraken 3")
    assert r.json()["reason"] == "maybe_same"
    assert [a["account_id"] for a in r.json()["accounts"]] == [alts, btc]
    assert r.json()["detail"].startswith("Is this key for Alt Kraken or Bitcoin Kraken?")


async def test_two_connects_of_one_key_at_once_make_one_account(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
) -> None:
    """Ruling 116 M2: connect takes the household's Kraken lock before it looks for the key,
    so the second waits for the first's commit, then finds the key connected."""
    fake_exchange.balances = balances(XXBT="0.25")
    async with app.state.session_factory() as holder:
        await exchange.connect(
            holder,
            app.state.data_keys,
            ACTOR,
            household.id,
            display_name="Kraken",
            key=SecretStr(KEY),
            secret=SecretStr(SECRET),
        )
        calls = fake_exchange.calls
        second = asyncio.create_task(_post_connect(logged_in, name="Kraken 2"))
        await asyncio.sleep(0.5)
        assert not second.done() and fake_exchange.calls == calls
        await holder.commit()
    r = await asyncio.wait_for(second, 10)
    assert (r.status_code, r.json()["reason"]) == (409, "taken")
    assert "connected already, to Kraken" in r.json()["detail"]
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(Account))).scalar_one() == 1


async def test_a_replacement_waits_for_a_connect_in_flight(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
) -> None:
    """Ruling 116 M2: Replace key takes the same lock, so it sees the key a connect stored."""
    fake_exchange.balances = balances(XXBT="0.25")
    first = await _connected(app, logged_in, name="Main")
    fake_exchange.balances = balances(XETH="2")
    async with app.state.session_factory() as holder:
        await exchange.connect(
            holder,
            app.state.data_keys,
            ACTOR,
            household.id,
            display_name="Second",
            key=SecretStr(KEY + "2"),
            secret=SecretStr(SECRET),
            another=True,
        )
        put = asyncio.create_task(_put_key(logged_in, first, key=KEY + "2"))
        await asyncio.sleep(0.5)
        assert not put.done()
        await holder.commit()
    r = await asyncio.wait_for(put, 10)
    assert (r.status_code, r.json()["reason"]) == (409, "taken")


async def test_a_sync_whose_account_was_deleted_meanwhile_reports_no_failure(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ruling 116 M3: the account deleted while its sync asked Kraken: nothing to record and
    no failure for an account that is gone."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)

    async def deleted_meanwhile(*_a: Any, **_k: Any) -> Any:
        async with _committed(app) as s:
            row = await s.get(Account, uuid.UUID(account_id))
            assert row is not None
            await banking.delete_account(
                s, ACTOR, row.id, row.household_id, confirm_name=row.display_name
            )
        raise RuntimeError("insert or update violates foreign key constraint")

    monkeypatch.setattr(exchange, "sync_account", deleted_meanwhile)
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    out = await exchange_jobs.kraken_sync(ctx, {"account_id": account_id})
    assert out["failures"] == [] and out["by_status"] == {} and out["synced"] == 0


# Archiving a Kraken account forgets its key


async def _archive(client: httpx.AsyncClient, account_id: str) -> httpx.Response:
    return await client.post(f"/api/v1/accounts/{account_id}/archive", headers=await _csrf(client))


async def test_archiving_a_kraken_account_forgets_its_key_and_it_comes_back_disconnected(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(ZEUR="10", XXBT="0.25")
    account_id = await _connected(app, logged_in)

    assert (await _archive(logged_in, account_id)).status_code == 204
    async with _committed(app) as s:
        count = (await s.execute(select(func.count()).select_from(ExchangeConnection))).scalar_one()
        assert count == 0
        # The account and its coins stay: archiving keeps its history.
        assert (await s.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 1
        audits = [
            (a.action, a.actor_user_id is not None, a.metadata_)
            for a in (
                await s.execute(
                    select(AuditLog)
                    .where(AuditLog.target_id == account_id)
                    .order_by(AuditLog.created_at, AuditLog.id)
                )
            ).scalars()
        ]
    # Said as Disconnect says it, with why, before the archive itself.
    assert audits[-2:] == [
        (
            "investments.exchange_disconnected",
            True,
            {"provider": "kraken", "reason": "account_archived"},
        ),
        ("account.archived", True, {}),
    ]
    (archived,) = (
        await logged_in.get("/api/v1/accounts", params={"include_archived": True})
    ).json()
    assert archived["archived_at"] is not None and archived["connection_status"] == "revoked"

    r = await logged_in.post(
        f"/api/v1/accounts/{account_id}/restore", headers=await _csrf(logged_in)
    )
    assert r.status_code == 200, r.text
    assert r.json()["archived_at"] is None and r.json()["connection_status"] == "revoked"
    # Restored disconnected: nothing to sync until a key is put on it again.
    synced = await logged_in.post("/api/v1/accounts/sync", headers=await _csrf(logged_in))
    assert synced.json()["runs"] == []
    assert (await _put_key(logged_in, account_id, key=KEY)).status_code == 202
    (listed,) = (await logged_in.get("/api/v1/accounts")).json()
    assert listed["connection_status"] == "active"


async def test_a_key_put_on_an_archived_kraken_account_stays_until_it_is_archived_again(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """Ruling 111: a key put on an archived account (the question's Connect again) keeps it
    archived, with its key; archiving it again forgets that key too."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    await _archive(logged_in, account_id)

    assert (await _put_key(logged_in, account_id, key=KEY)).status_code == 202
    (archived,) = (
        await logged_in.get("/api/v1/accounts", params={"include_archived": True})
    ).json()
    assert archived["archived_at"] is not None and archived["connection_status"] == "active"

    assert (await _archive(logged_in, account_id)).status_code == 204
    async with _committed(app) as s:
        count = (await s.execute(select(func.count()).select_from(ExchangeConnection))).scalar_one()
        assert count == 0


async def test_archiving_another_account_leaves_the_kraken_key_alone(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    await _connected(app, logged_in)
    r = await logged_in.post(
        "/api/v1/accounts",
        headers=await _csrf(logged_in),
        json={
            "display_name": "Cash",
            "manual_kind": "cash",
            "currency": "EUR",
            "amount": "0",
        },
    )
    assert r.status_code == 201, r.text

    assert (await _archive(logged_in, r.json()["id"])).status_code == 204
    async with _committed(app) as s:
        count = (await s.execute(select(func.count()).select_from(ExchangeConnection))).scalar_one()
        assert count == 1
        disconnects = (
            await s.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.action == "investments.exchange_disconnected")
            )
        ).scalar_one()
        assert disconnects == 0


async def test_archiving_a_kraken_account_waits_for_a_sync_in_flight(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    """The archive forgets the key under the account's sync lock, taken before its row's (the
    order a sync and a key replacement take them): a sync in flight finishes first, and none
    starts with the key after."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)
    async with app.state.session_factory() as holder:
        await exchange._lock_account(holder, uuid.UUID(account_id))
        archive = asyncio.create_task(_archive(logged_in, account_id))
        await asyncio.sleep(0.5)
        assert not archive.done()
        # The sync in flight writes to the account's row, which the archive hasn't locked.
        await banking.record_sync_result(
            holder, uuid.UUID(account_id), status="ok", error=None, synced_at=None
        )
        await holder.commit()
    r = await asyncio.wait_for(archive, 10)
    assert r.status_code == 204, r.text
    assert await _blobs(app) == []
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    calls = fake_exchange.calls
    assert (await exchange_jobs.kraken_sync(ctx, {"account_id": account_id}))["synced"] == 0
    assert fake_exchange.calls == calls


async def test_a_module_failing_after_the_key_went_fails_the_whole_archive(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_exchange: FakeExchange,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The key's deletion is the archive's own work: a later hook that raises rolls it back
    with everything else, so the account stays as it was, key and all."""
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = await _connected(app, logged_in)

    gone_meanwhile: list[int] = []

    async def refuses(session: AsyncSession, *_a: Any) -> None:
        # Investments' hook ran first: within the archive, the key is gone by now.
        gone_meanwhile.append(
            (
                await session.execute(select(func.count()).select_from(ExchangeConnection))
            ).scalar_one()
        )
        raise RuntimeError("a module could not let the account go")

    monkeypatch.setitem(account_archiving._items, "zz-refuses", refuses)
    assert account_archiving.names()[-2:] == ["investments", "zz-refuses"]
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(
        transport=transport, base_url="https://testserver", cookies=logged_in.cookies
    ) as client:
        r = await _archive(client, account_id)
    assert r.status_code == 500
    assert gone_meanwhile == [0]

    async with _committed(app) as s:
        account = await s.get(Account, uuid.UUID(account_id))
        assert account is not None and account.archived_at is None
        count = (await s.execute(select(func.count()).select_from(ExchangeConnection))).scalar_one()
        assert count == 1
        disconnects = (
            await s.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.action == "investments.exchange_disconnected")
            )
        ).scalar_one()
        assert disconnects == 0
