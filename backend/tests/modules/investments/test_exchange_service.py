"""Kraken, read-only: connecting with a key, syncing its coins into the ledger and its fiat
into the account's cash, and every hand-written path into a Kraken account refused.

Kraken itself is the suite's fake (`fake_exchange`, tests/conftest.py) and CoinGecko's search
the fake pricing's; nothing reaches the network. Keys, secrets, coins and figures are
invented. Every test lists `household` before `db` (see test_ledger.py).
"""

from __future__ import annotations

import base64
import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import crypto
from finpanel.core.audit import AuditLog
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import ledger, service, valuation
from finpanel.modules.investments.exchange import jobs as exchange_jobs
from finpanel.modules.investments.exchange import service as exchange
from finpanel.modules.investments.exchange.provider import (
    ExchangeAuthError,
    ExchangeBalance,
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
) -> Account:
    connected = await exchange.connect(
        db,
        keys,
        svc,
        pricing,
        ACTOR,
        household.id,
        display_name=name,
        key=SecretStr(key),
        secret=SecretStr(SECRET),
    )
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
    """Fiat is the account's provider balance, in the first fiat Kraken returns, every fiat
    summed at the day's ECB rate; a fiat with no rate is left out and named (Ruling 95)."""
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

    fake_exchange.balances = balances(ZUSD="5", ZEUR="1", XXBT="0.1")
    other = await _connect(db, keys, svc, pricing, household, name="Kraken 2", key=KEY + "2")
    assert other.currency == "USD"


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
    payload = DeletedEntry(
        id=uuid.uuid4(),
        holding_id=holding.id,
        account_id=kraken.id,
        instrument_id=holding.instrument_id,
        owner_child_id=None,
        day=TODAY,
        type="adjust",
        units=Decimal("1"),
        price=None,
        fees=None,
        cash_amount=None,
        cash_currency=None,
        source="kraken",
        external_id=None,
        note=None,
    )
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
    client: httpx.AsyncClient, *, key: str = KEY, name: str = "Kraken"
) -> httpx.Response:
    return await client.post(
        f"{BASE}/kraken",
        headers=await _csrf(client),
        json={"display_name": name, "key": key, "secret": SECRET},
    )


async def test_a_key_without_query_funds_is_refused_with_the_next_step(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.error = ExchangePermissionError("The key may not query funds")
    r = await _post_connect(logged_in)
    assert r.status_code == 409
    assert "Query Funds" in r.json()["detail"] and "tick" in r.json()["detail"]

    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    r = await _post_connect(logged_in)
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "Kraken refused the key. Create a key with only Query Funds ticked and paste both "
        "parts again."
    )

    fake_exchange.error = ExchangeRateLimited(datetime(2026, 10, 23, 14, 5, tzinfo=UTC))
    r = await _post_connect(logged_in)
    assert r.status_code == 409
    assert "14:05" in r.json()["detail"] and r.json()["retry_at"].startswith("2026-10-23T14:05")

    fake_exchange.error = ExchangeUnavailable("Kraken did not answer")
    r = await _post_connect(logged_in)
    assert r.status_code == 409 and "try again" in r.json()["detail"]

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
    body = r.json()
    assert body["kind"] == "exchange" and body["provider_name"] == "Kraken"
    assert body["balance"]["amount"] == "10.0000"
    assert fake_exchange.keys == [(KEY, SECRET)]
    account_id = uuid.UUID(body["id"])

    # A sync, and a key refused later: neither logs it either.
    ctx = JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)
    await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)})
    fake_exchange.error = ExchangeAuthError("Kraken refused the key")
    await exchange_jobs.kraken_sync(ctx, {"account_id": str(account_id)})
    refused = await _post_connect(logged_in, key=KEY + "x", name="Again")
    assert refused.status_code == 409

    async with _committed(app) as s:
        connection = (await s.execute(select(ExchangeConnection))).scalar_one()
        audits = list((await s.execute(select(AuditLog))).scalars())
        data_key = await app.state.data_keys.get(s)
    for blob, plain in ((connection.key_encrypted, KEY), (connection.secret_encrypted, SECRET)):
        assert plain.encode() not in blob
        assert crypto.decrypt(data_key, blob, b"exchange.kraken").decode() == plain
        with pytest.raises(crypto.DecryptionError):
            crypto.decrypt(data_key, blob, b"bank_connection:session_id")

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
    account_id = (await _post_connect(logged_in)).json()["id"]

    r = await logged_in.delete(f"{BASE}/kraken/{account_id}", headers=await _csrf(logged_in))
    assert r.status_code == 204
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
    account_id = (await _post_connect(logged_in)).json()["id"]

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
    account_id = uuid.UUID((await _post_connect(logged_in)).json()["id"])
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
    async with _committed(app) as s:
        account = await s.get(Account, account_id)
        connection = (await s.execute(select(ExchangeConnection))).scalar_one()
    assert account is not None
    assert (account.last_sync_status, account.last_synced_at) == ("credentials", synced_at)
    assert account.last_sync_error is not None and "Query Funds" in account.last_sync_error
    assert (connection.status, connection.last_error) == ("failed", account.last_sync_error)

    # Kraken busy: rate_limited, and the next good run puts it right.
    fake_exchange.error = ExchangeRateLimited()
    assert (await exchange_jobs.kraken_sync(ctx, {}))["by_status"] == {"rate_limited": 1}
    fake_exchange.error = None
    assert (await exchange_jobs.kraken_sync(ctx, {}))["by_status"] == {"ok": 1}
    async with _committed(app) as s:
        connection = (await s.execute(select(ExchangeConnection))).scalar_one()
    assert connection.status == "active" and connection.last_error is None


async def test_the_sync_job_skips_archived_and_unknown_accounts(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_exchange: FakeExchange
) -> None:
    fake_exchange.balances = balances(XXBT="0.25")
    account_id = uuid.UUID((await _post_connect(logged_in)).json()["id"])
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
