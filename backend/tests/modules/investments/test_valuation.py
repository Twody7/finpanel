"""Valuation: a day's value per owner, the daily snapshots, the change since last month and since
January, freezing a month, the backfill and the `investments.snapshot` job.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown. Dates sit around a fixed
today (`valuation.today` is patched); every figure is invented.
"""

from __future__ import annotations

import base64
import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

import pytest
from fastapi import FastAPI
from sqlalchemy import event, func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import fx, jobs, ledger, valuation
from finpanel.modules.investments.models import (
    FxRate,
    Holding,
    Instrument,
    InvestmentMonthClose,
    LedgerEntry,
    Price,
    ValuationSnapshot,
)
from finpanel.modules.investments.schemas import EntryIn
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.worker.runner import JobContext
from tests.conftest import MASTER_KEY
from tests.modules.investments.conftest import FakeEcb, FakePricing

TODAY = date(2026, 10, 23)
ACTOR = uuid.uuid4()


@pytest.fixture(autouse=True)
def _today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)


# Builders


async def _account(
    db: AsyncSession,
    household: Household,
    name: str,
    *,
    owner: uuid.UUID | None = None,
    kind: str = "manual",
) -> Account:
    account = Account(
        household_id=household.id,
        kind=kind,
        manual_kind="broker_cash" if kind == "manual" else None,
        display_name=name,
        currency="EUR",
        owner_child_id=owner,
    )
    db.add(account)
    await db.flush()
    return account


async def _instrument(
    db: AsyncSession,
    household: Household,
    symbol: str,
    *,
    kind: str = "etf",
    currency: str = "EUR",
    yahoo: bool = True,
) -> Instrument:
    instrument = Instrument(
        household_id=household.id,
        kind=kind,
        name=f"Example {symbol}",
        symbol=symbol,
        exchange="CRYPTO" if kind == "crypto" else "AMS",
        currency=currency,
        yahoo_symbol=f"{symbol}.AS" if yahoo and kind != "crypto" else None,
        coingecko_id=f"coin-{symbol.lower()}" if kind == "crypto" else None,
    )
    db.add(instrument)
    await db.flush()
    return instrument


async def _holding(
    db: AsyncSession, account: Account, instrument: Instrument, *, source: str = "manual"
) -> Holding:
    holding = Holding(
        account_id=account.id,
        instrument_id=instrument.id,
        source=source,
        exchange_asset=instrument.symbol if source == "exchange" else None,
    )
    db.add(holding)
    await db.flush()
    return holding


async def _entry(
    db: AsyncSession,
    holding: Holding,
    units: str,
    day: date,
    *,
    owner: uuid.UUID | None = None,
    type_: str | None = None,
) -> None:
    amount = Decimal(units)
    db.add(
        LedgerEntry(
            holding_id=holding.id,
            owner_child_id=owner,
            day=day,
            type=type_ or ("buy" if amount > 0 else "sell"),
            units=amount,
            source="manual",
        )
    )
    await db.flush()


async def _price(
    db: AsyncSession,
    instrument: Instrument,
    day: date,
    price: str,
    *,
    close: bool = True,
    currency: str | None = None,
) -> None:
    db.add(
        Price(
            instrument_id=instrument.id,
            as_of=datetime.combine(day, time(23, 59, 59) if close else time(12), UTC),
            day=day,
            price=Decimal(price),
            currency=currency or instrument.currency,
            provider="history" if close else "yahoo",
            is_close=close,
        )
    )
    await db.flush()


async def _snapshot(
    db: AsyncSession, household: Household, day: date, owner: uuid.UUID | None = None
) -> ValuationSnapshot | None:
    owned = (
        ValuationSnapshot.owner_child_id.is_(None)
        if owner is None
        else ValuationSnapshot.owner_child_id == owner
    )
    return (
        await db.execute(
            select(ValuationSnapshot)
            .where(
                ValuationSnapshot.household_id == household.id,
                ValuationSnapshot.day == day,
                owned,
            )
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


def _d(value: str) -> Decimal:
    return Decimal(value)


# Who counts


@dataclass
class Family:
    child: uuid.UUID
    other_child: uuid.UUID
    broker: Account
    childs_broker: Account
    etf: Instrument


@pytest.fixture
async def family(household: Household, db: AsyncSession) -> Family:
    child = HouseholdChild(household_id=household.id, name="Kid")
    other = HouseholdChild(household_id=household.id, name="Other kid")
    db.add_all([child, other])
    await db.flush()
    broker = await _account(db, household, "Broker")
    childs = await _account(db, household, "Kid's broker", owner=child.id)
    others = await _account(db, household, "Other kid's broker", owner=other.id)
    etf = await _instrument(db, household, "EXW")
    await _price(db, etf, date(2026, 10, 22), "10")
    shared = await _holding(db, broker, etf)
    await _entry(db, shared, "5", date(2026, 1, 5))
    await _entry(db, shared, "2", date(2026, 2, 5), owner=child.id)
    await _entry(db, await _holding(db, childs, etf), "3", date(2026, 3, 5))
    # The other child's entry in the kid's account is the kid's: the account decides.
    await _entry(db, await _holding(db, others, etf), "7", date(2026, 3, 5))
    return Family(child.id, other.id, broker, childs, etf)


async def test_children_and_their_accounts_never_count_for_the_household(
    household: Household, db: AsyncSession, family: Family
) -> None:
    mine = await valuation.value_on(db, household.id, None, TODAY)
    assert mine.value == _d("50.0000")
    assert mine.by_kind == {"etf": _d("50.0000")}
    assert (mine.currency, mine.missing) == ("EUR", 0)

    kid = await valuation.value_on(db, household.id, family.child, TODAY)
    # 2 of the kid's in the household's broker, 3 in the kid's own account.
    assert kid.value == _d("50.0000")
    other = await valuation.value_on(db, household.id, family.other_child, TODAY)
    assert other.value == _d("70.0000")

    household_scope = await valuation.scope(db, household.id, None)
    assert [(s.account_id, s.whole) for s in household_scope] == [(family.broker.id, False)]
    kid_scope = {
        s.account_id: s.whole for s in await valuation.scope(db, household.id, family.child)
    }
    assert kid_scope == {family.broker.id: False, family.childs_broker.id: True}

    assert await valuation.write_snapshots(db, household.id, TODAY, TODAY) == 3
    own = await _snapshot(db, household, TODAY)
    assert own is not None and own.value == _d("50.0000")
    kids = await _snapshot(db, household, TODAY, family.child)
    assert kids is not None and kids.value == _d("50.0000")


async def test_a_kraken_holding_counts_for_whoever_owns_the_account(
    household: Household, db: AsyncSession, family: Family
) -> None:
    kraken = await _account(db, household, "Kraken", owner=family.child, kind="exchange")
    coin = await _instrument(db, household, "EXC", kind="crypto")
    holding = await _holding(db, kraken, coin, source="exchange")
    in_scope = await valuation.scope(db, household.id, family.child)
    assert any(s.holding_id == holding.id and s.whole for s in in_scope)
    assert all(s.holding_id != holding.id for s in await valuation.scope(db, household.id, None))


# Prices


@pytest.fixture
async def holdings(household: Household, db: AsyncSession) -> dict[str, Instrument]:
    broker = await _account(db, household, "Broker")
    stale = await _instrument(db, household, "OLD")
    never = await _instrument(db, household, "NEW")
    usd = await _instrument(db, household, "USS", kind="stock", currency="USD")
    await _price(db, stale, date(2026, 10, 1), "10")
    await _price(db, usd, TODAY, "10", close=False)
    db.add(FxRate(day=date(2026, 10, 22), currency="USD", per_eur=Decimal("1.25")))
    await _entry(db, await _holding(db, broker, stale), "4", date(2026, 9, 1))
    await _entry(db, await _holding(db, broker, never), "3", date(2026, 9, 1))
    await _entry(db, await _holding(db, broker, usd), "2", date(2026, 9, 1))
    return {"stale": stale, "never": never, "usd": usd}


async def test_a_stale_price_still_counts_and_a_never_priced_listing_is_left_out(
    household: Household, db: AsyncSession, holdings: dict[str, Instrument]
) -> None:
    for live in (False, True):
        day = await valuation.value_on(db, household.id, None, TODAY, live=live)
        assert day.missing == 1
        # 4 x 10 at the 1 October price, and 2 x 10 USD at 1.25 a euro.
        assert day.value == _d("56.0000")
        assert day.by_kind == {"etf": _d("40.0000"), "stock": _d("16.0000")}
    # Before the US listing's first price it is left out too.
    early = await valuation.value_on(db, household.id, None, date(2026, 10, 2))
    assert (early.value, early.missing) == (_d("40.0000"), 2)


async def test_live_reads_the_latest_quote_over_the_days_close(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "1", date(2026, 9, 1))
    await _price(db, etf, TODAY, "10")
    db.add(
        Price(
            instrument_id=etf.id,
            as_of=datetime(2026, 10, 24, 1, tzinfo=UTC),
            day=date(2026, 10, 24),
            price=Decimal("12"),
            currency="EUR",
            provider="yahoo",
            is_close=False,
        )
    )
    await db.flush()
    assert (await valuation.value_on(db, household.id, None, TODAY)).value == _d("10.0000")
    assert (await valuation.value_on(db, household.id, None, TODAY, live=True)).value == _d(
        "12.0000"
    )


async def test_broker_cash_is_not_in_the_value(household: Household, db: AsyncSession) -> None:
    broker = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("1000.0000"),
    )
    etf = await _instrument(db, household, "EXW")
    await _price(db, etf, date(2026, 10, 22), "10")
    await _entry(db, await _holding(db, broker, etf), "2", date(2026, 9, 1))
    day = await valuation.value_on(db, household.id, None, TODAY)
    assert day.value == _d("20.0000")
    assert day.by_kind == {"etf": _d("20.0000")}


# Added


async def test_moving_coins_between_two_wallets_adds_nothing(
    household: Household, db: AsyncSession
) -> None:
    coin = await _instrument(db, household, "EXC", kind="crypto")
    await _price(db, coin, date(2026, 9, 30), "100")
    a = await _holding(db, await _account(db, household, "Wallet A"), coin)
    b = await _holding(db, await _account(db, household, "Wallet B"), coin)
    await _entry(db, a, "1", date(2026, 10, 1))
    await _entry(db, a, "-1", date(2026, 10, 20), type_="adjust")
    await _entry(db, b, "1", date(2026, 10, 20), type_="adjust")

    bought = await valuation.value_on(db, household.id, None, date(2026, 10, 1))
    assert (bought.value, bought.added) == (_d("100.0000"), _d("100.0000"))
    moved = await valuation.value_on(db, household.id, None, date(2026, 10, 20))
    assert (moved.value, moved.added) == (_d("100.0000"), _d("0.0000"))


# Variation


@pytest.fixture
async def ledger_this_year(household: Household, db: AsyncSession) -> Instrument:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    holding = await _holding(db, broker, etf)
    await _entry(db, holding, "10", date(2025, 12, 1), type_="opening")
    await _entry(db, holding, "5", date(2026, 3, 2))
    await _price(db, etf, date(2025, 12, 31), "10")
    await _price(db, etf, date(2026, 3, 2), "12")
    await _price(db, etf, date(2026, 9, 30), "18")
    await _price(db, etf, TODAY, "20", close=False)
    await valuation.write_snapshots(db, household.id, date(2025, 12, 31), TODAY - timedelta(1))
    return etf


async def test_since_january_reads_31_december_and_reports_what_was_added(
    household: Household, db: AsyncSession, ledger_this_year: Instrument
) -> None:
    got = await valuation.variation(db, household.id, None, TODAY)
    year = got.since_year
    assert year is not None
    assert year.base_day == date(2025, 12, 31)
    # 10 x 10 then; 15 x 20 now. The 5 bought on 2 March added 5 x 12.
    assert year.change == _d("200.0000")
    assert year.added == _d("60.0000")
    # The market's part only: (200 - 60) of (100 + 60), never the 200% the buy would make it.
    assert year.pct == _d("87.50")

    recent = got.last_30_days
    assert recent is not None
    # Today less 30 days, a rolling window: never the previous month's last day.
    assert recent.base_day == date(2026, 9, 23)
    assert recent.change == _d("120.0000")  # 15 x 12 -> 15 x 20
    assert recent.added == _d("0.0000")
    assert recent.pct == _d("66.67")


async def test_without_a_year_end_snapshot_the_first_one_is_the_base(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "2", date(2026, 10, 19))
    await _price(db, etf, date(2026, 10, 19), "10")
    await _price(db, etf, TODAY, "11", close=False)

    nothing = await valuation.variation(db, household.id, None, TODAY)
    assert (nothing.last_30_days, nothing.since_year) == (None, None)

    await valuation.write_snapshots(db, household.id, date(2026, 10, 20), date(2026, 10, 22))
    got = await valuation.variation(db, household.id, None, TODAY)
    for change in (got.last_30_days, got.since_year):
        assert change is not None
        assert change.base_day == date(2026, 10, 20)
        assert change.change == _d("2.0000")
        assert change.added == _d("0.0000")
        assert change.pct == _d("10.00")


async def test_a_base_worth_nothing_counts_only_what_was_added(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    holding = await _holding(db, broker, etf)
    await _entry(db, holding, "1", date(2026, 9, 1))
    await _entry(db, holding, "-1", date(2026, 9, 2))
    await _entry(db, holding, "2", date(2026, 10, 5))
    await _price(db, etf, date(2026, 9, 1), "10")
    await valuation.write_snapshots(db, household.id, date(2026, 9, 30), date(2026, 10, 22))
    month = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert month is not None
    # What was added alone: the market did nothing to it.
    assert (month.change, month.added, month.pct) == (_d("20.0000"), _d("20.0000"), _d("0.00"))


async def test_a_partial_sale_is_money_out_and_the_percentage_is_the_markets(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    holding = await _holding(db, broker, etf)
    await _entry(db, holding, "10", date(2026, 8, 1), type_="opening")
    # 2 sold on the base day itself, and 3 of the 8 left on 10 October.
    await _entry(db, holding, "-2", date(2026, 9, 30))
    await _entry(db, holding, "-3", date(2026, 10, 10))
    await _price(db, etf, date(2026, 8, 1), "10")
    await _price(db, etf, date(2026, 10, 10), "12")
    await _price(db, etf, TODAY, "15", close=False)
    await valuation.write_snapshots(db, household.id, date(2026, 9, 30), TODAY - timedelta(1))

    base_day = await valuation.value_on(db, household.id, None, date(2026, 9, 30))
    # The base day's own sale is in the base: 8 x 10, with 2 x 10 out that day.
    assert (base_day.value, base_day.added) == (_d("80.0000"), _d("-20.0000"))
    sale_day = await valuation.value_on(db, household.id, None, date(2026, 10, 10))
    # Money out is a negative added: minus the units sold times that day's price.
    assert (sale_day.value, sale_day.added) == (_d("60.0000"), _d("-36.0000"))

    month = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert month is not None and month.base_day == date(2026, 9, 30)
    # 80 then, 5 x 15 now. Only the sale after the base counts as taken out; the market made
    # 8 x 2 to 10 October, then 5 x 3: 31, on the 80 there (what was taken out never shrinks
    # it).
    assert (month.change, month.added, month.pct) == (_d("-5.0000"), _d("-36.0000"), _d("38.75"))


def test_the_percentage_counts_only_what_the_market_did() -> None:
    # +603.47 with 507.90 added is +95.57 of the market's on 24,646.70: never +2.5%.
    assert valuation.market_pct(_d("603.47"), _d("24138.80"), _d("507.90")) == _d("0.39")
    # Nothing there and nothing put in: no percentage.
    assert valuation.market_pct(_d("0"), _d("0"), _d("0")) is None
    assert valuation.market_pct(_d("50"), _d("0"), _d("-10")) is None
    # Money taken out is not a loss, and never shrinks what the market moved: 100 with 60 out
    # and +10 from the market is +10%, not +25%.
    assert valuation.market_pct(_d("-50"), _d("100"), _d("-60")) == _d("10.00")
    # 10,000 that gains 2%, then 90% sold: still about +2%.
    assert valuation.market_pct(_d("-8980"), _d("10000"), _d("-9180")) == _d("2.00")


# Freezing a month, and a recompute that leaves it alone


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


@dataclass
class Closed:
    account: Account
    etf: Instrument


@pytest.fixture
async def closed_september(app: FastAPI, household: Household) -> Closed:
    """Ten units held since August at 10, snapshots up to yesterday, September frozen. All of
    it committed: the job reads it from sessions of its own."""
    async with app.state.session_factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, await _holding(s, broker, etf), "10", date(2026, 8, 1), type_="opening")
        await _price(s, etf, date(2026, 8, 1), "10")
        await valuation.write_snapshots(s, household.id, date(2026, 9, 1), TODAY - timedelta(1))
        await valuation.freeze_month(s, household.id, date(2026, 9, 1))
        await s.commit()
        return Closed(broker, etf)


async def test_a_backdated_buy_into_a_closed_month_recomputes_it_and_freezes_it_again(
    app: FastAPI,
    household: Household,
    closed_september: Closed,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    factory = app.state.session_factory
    async with factory() as s:
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
        assert (close.month, close.value, close.currency) == (
            date(2026, 9, 1),
            _d("100.0000"),
            "EUR",
        )
        await ledger.record(
            s,
            ACTOR,
            household.id,
            EntryIn(
                type="buy",
                instrument_id=closed_september.etf.id,
                account_id=closed_september.account.id,
                day=date(2026, 9, 15),
                units=Decimal("5"),
            ),
        )
        await s.commit()
        queued = (
            (await s.execute(select(JobRun).where(JobRun.job_name == "investments.snapshot")))
            .scalars()
            .all()
        )
        assert [(r.status, r.payload) for r in queued] == [("queued", {"from": "2026-09-15"})]

    result = await jobs.snapshot(_ctx(app), queued[0].payload)
    assert result["status"] == "ok"

    async with factory() as s:
        before = await _snapshot(s, household, date(2026, 9, 14))
        on_the_day = await _snapshot(s, household, date(2026, 9, 15))
        month_end = await _snapshot(s, household, date(2026, 9, 30))
        today = await _snapshot(s, household, TODAY)
        assert before is not None and before.value == _d("100.0000")
        assert on_the_day is not None
        assert (on_the_day.value, on_the_day.added) == (_d("150.0000"), _d("50.0000"))
        assert month_end is not None and month_end.value == _d("150.0000")
        assert today is not None and today.value == _d("150.0000")
        # September holds what the ledger now says it held on its last day: the 5 recorded
        # late are no gain since its close (Ruling 29).
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
        assert close.value == _d("150.0000")
        month = (await valuation.variation(s, household.id, None, TODAY)).last_30_days
        assert month is not None
        assert (month.base_day, month.change, month.added) == (
            date(2026, 9, 23),
            _d("0.0000"),
            _d("0"),
        )


async def test_a_month_closed_before_any_holding_was_recorded_is_frozen_again(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    """The adoption path: September closed with nothing recorded (frozen at 0), then the
    holdings of years entered with their real dates. Never a gain of everything held (I1)."""
    factory = app.state.session_factory
    async with factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        await _price(s, etf, date(2026, 8, 1), "10")
        await valuation.freeze_month(s, household.id, date(2026, 9, 1))
        await s.commit()
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
        assert close.value == _d("0")
        await ledger.record(
            s,
            ACTOR,
            household.id,
            EntryIn(
                type="buy",
                instrument_id=etf.id,
                account_id=broker.id,
                day=date(2026, 8, 1),
                units=_d("10"),
            ),
        )
        await s.commit()
        (run,) = (
            (await s.execute(select(JobRun).where(JobRun.job_name == valuation.JOB_NAME)))
            .scalars()
            .all()
        )
        assert run.payload == {"from": "2026-08-01"}
        # Before the recompute runs, the month it will freeze again is valued live.
        early = (await valuation.variation(s, household.id, None, TODAY)).last_30_days

    await jobs.snapshot(_ctx(app), run.payload)
    async with factory() as s:
        await s.execute(update(JobRun).values(status="success"))
        await s.commit()
        close = (
            await s.execute(select(InvestmentMonthClose).execution_options(populate_existing=True))
        ).scalar_one()
        assert close.value == _d("100.0000")
        settled = (await valuation.variation(s, household.id, None, TODAY)).last_30_days
    assert settled is not None
    assert (settled.base_day, settled.change, settled.added, settled.pct) == (
        date(2026, 9, 23),
        _d("0.0000"),
        _d("0"),
        _d("0.00"),
    )
    assert early == settled


async def test_a_recompute_from_after_a_closed_month_leaves_it_frozen(
    app: FastAPI,
    household: Household,
    closed_september: Closed,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    """Only a change dated on or before a closed month's last day freezes it again: a later
    price correction alone never moves it."""
    factory = app.state.session_factory
    async with factory() as s:
        await s.execute(update(Price).values(price=_d("12")))
        await s.commit()
    await jobs.snapshot(_ctx(app), {"from": "2026-10-02"})
    await jobs.snapshot(_ctx(app), {})
    async with factory() as s:
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
        assert close.value == _d("100.0000")


@pytest.mark.parametrize("status", ["queued", "running"])
async def test_a_backdated_buy_is_never_read_as_the_markets_before_its_recompute_runs(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    status: str,
) -> None:
    """The change right after a backdated save, while the recompute waits or runs, is the one
    it shows once the recompute has run (C1)."""
    factory = app.state.session_factory
    async with factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, await _holding(s, broker, etf), "10", date(2026, 8, 1), type_="opening")
        await _price(s, etf, date(2026, 8, 1), "10")
        await _price(s, etf, date(2026, 9, 10), "11")
        await _price(s, etf, date(2026, 10, 5), "12")
        await _price(s, etf, TODAY, "13", close=False)
        await valuation.write_snapshots(s, household.id, date(2026, 9, 1), TODAY - timedelta(1))
        await s.commit()
        # Before the month's base, and after it.
        for day, units in ((date(2026, 9, 15), "5"), (date(2026, 10, 10), "2")):
            await ledger.record(
                s,
                ACTOR,
                household.id,
                EntryIn(
                    type="buy",
                    instrument_id=etf.id,
                    account_id=broker.id,
                    day=day,
                    units=Decimal(units),
                ),
            )
        await s.commit()
        (run,) = (
            (await s.execute(select(JobRun).where(JobRun.job_name == "investments.snapshot")))
            .scalars()
            .all()
        )
        assert run.payload == {"from": "2026-09-15"}
        run.status = status
        await s.commit()
        early = await valuation.variation(s, household.id, None, TODAY)

    await jobs.snapshot(_ctx(app), run.payload)
    async with factory() as s:
        await s.execute(update(JobRun).values(status="success"))
        await s.commit()
        settled = await valuation.variation(s, household.id, None, TODAY)

    assert early == settled
    month = settled.last_30_days
    assert month is not None
    # 15 x 11 thirty days ago; 17 x 13 now; the 2 bought on 10 Oct added 2 x 12.
    assert (month.base_day, month.change, month.added) == (
        date(2026, 9, 23),
        _d("56.0000"),
        _d("24.0000"),
    )
    year = settled.since_year
    assert year is not None
    # From the first snapshot (1 Sep, 10 x 10): 5 x 11 and 2 x 12 added.
    assert (year.base_day, year.change, year.added) == (
        date(2026, 9, 1),
        _d("121.0000"),
        _d("79.0000"),
    )


async def test_an_entry_recorded_after_the_days_snapshot_is_not_read_as_the_market_next_day(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Today's snapshot is written at 23:30 UTC; a buy dated today recorded after it (an
    evening in the Americas) is recomputed into it, so tomorrow it reads as added (I3)."""
    factory = app.state.session_factory
    async with factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, await _holding(s, broker, etf), "10", date(2026, 8, 1), type_="opening")
        await _price(s, etf, date(2026, 8, 1), "10")
        await valuation.write_snapshots(s, household.id, date(2026, 9, 1), TODAY)
        await s.commit()
        await ledger.record(
            s,
            ACTOR,
            household.id,
            EntryIn(
                type="buy", instrument_id=etf.id, account_id=broker.id, day=TODAY, units=_d("5")
            ),
        )
        await s.commit()
        runs = (
            (await s.execute(select(JobRun).where(JobRun.job_name == valuation.JOB_NAME)))
            .scalars()
            .all()
        )
        assert [r.payload for r in runs] == [{"from": TODAY.isoformat()}]

    await jobs.snapshot(_ctx(app), runs[0].payload)
    async with factory() as s:
        await s.execute(update(JobRun).values(status="success"))
        await s.commit()
        written = await _snapshot(s, household, TODAY)
        assert written is not None and (written.value, written.added) == (_d("150"), _d("50"))
        # The next day, before its own snapshot: the 5 bought are added, not the market's.
        monkeypatch.setattr(valuation, "today", lambda: TODAY + timedelta(days=1))
        month = (
            await valuation.variation(s, household.id, None, TODAY + timedelta(days=1))
        ).last_30_days
    assert month is not None
    assert (month.change, month.added, month.pct) == (_d("50"), _d("50"), _d("0.00"))


async def test_deleting_an_account_names_its_holdings_and_rewrites_the_history_without_them(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    """The confirmation names the holdings and their entries, and the delete queues the
    snapshots' recompute from the account's first entry: afterwards no figure reads the
    removal as a market loss, and a closed month holds what is left (I2)."""
    factory = app.state.session_factory
    async with factory() as s:
        keep = await _account(s, household, "Kept broker")
        gone = await _account(s, household, "Closed broker")
        etf = await _instrument(s, household, "EXW")
        coin = await _instrument(s, household, "CNX", kind="crypto")
        await _entry(s, await _holding(s, keep, etf), "10", date(2026, 8, 1), type_="opening")
        sold = await _holding(s, gone, etf)
        await _entry(s, sold, "4", date(2026, 9, 3))
        await _entry(s, sold, "-4", date(2026, 9, 20))
        await _entry(s, await _holding(s, gone, coin), "2", date(2026, 9, 10))
        await _price(s, etf, date(2026, 8, 1), "10")
        await _price(s, coin, date(2026, 8, 1), "50")
        await valuation.write_snapshots(s, household.id, date(2025, 12, 31), TODAY - timedelta(1))
        await valuation.freeze_month(s, household.id, date(2026, 9, 1))
        await s.commit()
        gone_id = gone.id

        counts = dict((await banking.account_deletion(s, gone_id, household.id)).items)
        # Holdings that hold something now, and every entry that goes with them.
        assert (counts["holdings"], counts["investment_entries"]) == (1, 3)
        empty = dict((await banking.account_deletion(s, keep.id, household.id)).items)
        assert (empty["holdings"], empty["investment_entries"]) == (1, 1)

        await banking.delete_account(s, ACTOR, gone_id, household.id, confirm_name="Closed broker")
        await s.commit()
        (run,) = (
            (await s.execute(select(JobRun).where(JobRun.job_name == valuation.JOB_NAME)))
            .scalars()
            .all()
        )
        assert run.payload == {"from": "2026-09-03"}

    await jobs.snapshot(_ctx(app), run.payload)
    async with factory() as s:
        await s.execute(update(JobRun).values(status="success"))
        await s.commit()
        mid = await _snapshot(s, household, date(2026, 9, 15))
        assert mid is not None and mid.value == _d("100.0000")
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
        assert close.value == _d("100.0000")
        found = await valuation.variation(s, household.id, None, TODAY)
    month, year = found.last_30_days, found.since_year
    assert month is not None and year is not None
    assert (month.change, month.added, month.pct) == (_d("0"), _d("0"), _d("0.00"))
    # The kept broker's 10 came in on 1 Aug: added, and nothing lost to the market.
    assert (year.change, year.added, year.pct) == (_d("100"), _d("100"), _d("0.00"))


async def test_deleting_the_only_account_with_holdings_clears_their_history(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    factory = app.state.session_factory
    async with factory() as s:
        gone = await _account(s, household, "Closed broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, await _holding(s, gone, etf), "10", date(2026, 3, 2))
        await _price(s, etf, date(2026, 3, 2), "10")
        await valuation.write_snapshots(s, household.id, date(2025, 12, 31), TODAY - timedelta(1))
        await s.commit()
        await banking.delete_account(s, ACTOR, gone.id, household.id, confirm_name="Closed broker")
        await s.commit()
    await jobs.snapshot(_ctx(app), {"from": "2026-03-02"})
    async with factory() as s:
        assert await _snapshot(s, household, date(2026, 6, 1)) is None
        year = (await valuation.variation(s, household.id, None, TODAY)).since_year
    assert year is not None and (year.change, year.added) == (_d("0"), _d("0"))


async def test_the_daily_run_drops_listings_picked_but_never_held(
    app: FastAPI, household: Household, fake_pricing: FakePricing, fake_ecb: FakeEcb
) -> None:
    """Record a buy creates the listing on pick (Ruling 17): a cancelled pick leaves it and
    its prices behind, until the next daily run a day later (M5)."""
    long_ago = datetime.now(UTC) - timedelta(days=2)
    async with app.state.session_factory() as s:
        broker = await _account(s, household, "Broker")
        kraken = await _account(s, household, "Kraken", kind="exchange")
        picked = await _instrument(s, household, "OLD")
        fresh = await _instrument(s, household, "NEW")
        held = await _instrument(s, household, "HLD")
        at_kraken = await _instrument(s, household, "KRK", kind="crypto")
        emptied = await _instrument(s, household, "EMP")
        await _price(s, picked, date(2026, 10, 20), "5")
        await _entry(s, await _holding(s, broker, held), "1", date(2026, 10, 1))
        await _holding(s, kraken, at_kraken, source="exchange")
        # Its only entry deleted: a holding with nothing in it.
        await _holding(s, broker, emptied)
        for instrument in (picked, held, at_kraken, emptied):
            instrument.created_at = long_ago
        await s.commit()
        ids = {i.symbol: i.id for i in (picked, fresh, held, at_kraken, emptied)}

    await jobs.snapshot(_ctx(app), {})
    async with app.state.session_factory() as s:
        left = set((await s.execute(select(Instrument.symbol))).scalars())
        assert left == {"NEW", "HLD", "KRK"}
        assert (
            await s.execute(select(func.count()).where(Price.instrument_id == ids["OLD"]))
        ).scalar_one() == 0


def _run(status: str, payload: dict[str, Any], minute: int) -> JobRun:
    at = datetime(2026, 10, 22, 12, minute, tzinfo=UTC)
    return JobRun(
        job_name="investments.snapshot",
        status=status,
        payload=payload,
        created_at=at,
        finished_at=at,
    )


async def test_the_daily_run_redoes_a_recompute_that_failed(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    factory = app.state.session_factory
    async with factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        holding = await _holding(s, broker, etf)
        await _entry(s, holding, "10", date(2026, 8, 1), type_="opening")
        await _price(s, etf, date(2026, 8, 1), "10")
        await valuation.write_snapshots(s, household.id, date(2026, 9, 1), TODAY - timedelta(1))
        # A backdated buy whose recompute then failed: its snapshots are stale.
        await _entry(s, holding, "5", date(2026, 9, 15))
        s.add_all(
            [
                _run("success", {}, 0),
                _run("failed", {"from": "2026-09-15"}, 1),
            ]
        )
        await s.commit()
        stale = await _snapshot(s, household, date(2026, 9, 20))
        assert stale is not None and stale.value == _d("100.0000")

    result = await jobs.snapshot(_ctx(app), {})
    assert result["redone_from"] == "2026-09-15"
    async with factory() as s:
        fixed = await _snapshot(s, household, date(2026, 9, 20))
        assert fixed is not None and fixed.value == _d("150.0000")


async def test_only_failures_nothing_has_covered_since_are_redone(
    app: FastAPI, household: Household
) -> None:
    async with app.state.session_factory() as s:
        s.add_all(
            [
                # Failed, then a daily run succeeded: that one already redid it.
                _run("failed", {"from": "2026-08-01"}, 0),
                _run("success", {}, 1),
                # Failed, then a successful recompute from as early covered it.
                _run("failed", {"from": "2026-09-10"}, 2),
                _run("success", {"from": "2026-09-01"}, 3),
                # Failed, and a later recompute started after its day: still owed.
                _run("failed", {"from": "2026-10-02"}, 4),
                _run("success", {"from": "2026-10-05"}, 5),
            ]
        )
        await s.commit()
        assert await jobs._failed_from(s, TODAY) == date(2026, 10, 2)


async def test_freezing_a_month_computes_its_last_day_when_missing(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "3", date(2026, 8, 1))
    await _price(db, etf, date(2026, 8, 1), "10")
    await _price(db, etf, date(2026, 9, 30), "11")
    await valuation.freeze_month(db, household.id, date(2026, 9, 17))
    close = (await db.execute(select(InvestmentMonthClose))).scalar_one()
    assert (close.month, close.value) == (date(2026, 9, 1), _d("33.0000"))
    snap = await _snapshot(db, household, date(2026, 9, 30))
    assert snap is not None and snap.value == _d("33.0000")

    # Closing it again (after a reopen) takes the figure of the day.
    await db.execute(
        update(Price)
        .where(Price.instrument_id == etf.id, Price.day == date(2026, 9, 30))
        .values(price=Decimal("12"))
    )
    await valuation.write_snapshots(db, household.id, date(2026, 9, 30), date(2026, 9, 30))
    await valuation.freeze_month(db, household.id, date(2026, 9, 1))
    close = (
        await db.execute(select(InvestmentMonthClose).execution_options(populate_existing=True))
    ).scalar_one()
    assert close.value == _d("36.0000")


# The job's other runs


async def test_the_daily_run_catches_up_from_the_last_snapshot(
    app: FastAPI, household: Household, fake_pricing: FakePricing, fake_ecb: FakeEcb
) -> None:
    async with app.state.session_factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, await _holding(s, broker, etf), "1", date(2026, 10, 1))
        await _price(s, etf, date(2026, 10, 1), "10")
        await valuation.write_snapshots(s, household.id, date(2026, 10, 19), date(2026, 10, 20))
        await s.commit()

    result = await jobs.snapshot(_ctx(app), {})
    assert result == {"status": "ok", "written": 4, "history_failed": 0}
    async with app.state.session_factory() as s:
        days = (
            (await s.execute(select(ValuationSnapshot.day).order_by(ValuationSnapshot.day.asc())))
            .scalars()
            .all()
        )
    assert days == [date(2026, 10, d) for d in (19, 20, 21, 22, 23)]


async def test_a_daily_run_missed_while_the_host_slept_still_writes_that_day_after_midnight(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The 23:30 run of the 23rd was missed; the worker catches it up at 00:20 on the 24th.
    async with app.state.session_factory() as s:
        broker = await _account(s, household, "Broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, await _holding(s, broker, etf), "1", date(2026, 10, 1))
        await _price(s, etf, date(2026, 10, 1), "10")
        await valuation.write_snapshots(s, household.id, date(2026, 10, 22), date(2026, 10, 22))
        await s.commit()
    monkeypatch.setattr(valuation, "today", lambda: date(2026, 10, 24))

    assert (await jobs.snapshot(_ctx(app), {}))["status"] == "ok"
    async with app.state.session_factory() as s:
        days = (
            (await s.execute(select(ValuationSnapshot.day).order_by(ValuationSnapshot.day.asc())))
            .scalars()
            .all()
        )
    assert days == [date(2026, 10, 22), date(2026, 10, 23), date(2026, 10, 24)]


# Backfill


def _svc(db: AsyncSession) -> SettingsService:
    return SettingsService(db, DataKeyProvider(base64.b64decode(MASTER_KEY)))


def _every_day(start: date, end: date, rates: dict[str, Decimal]) -> dict[date, Any]:
    days: dict[date, Any] = {}
    day = start
    while day <= end:
        if day.weekday() < 5:
            days[day] = dict(rates)
        day += timedelta(days=1)
    return days


async def test_backfill_values_each_month_end_from_history_and_the_ledger(
    household: Household, db: AsyncSession, fake_pricing: FakePricing, fake_ecb: FakeEcb
) -> None:
    from finpanel.modules.investments.instruments import listing_of
    from finpanel.modules.investments.pricing import service as pricing_service

    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    usd = await _instrument(db, household, "USS", kind="stock", currency="USD")
    await _entry(db, await _holding(db, broker, etf), "10", date(2025, 12, 1), type_="opening")
    await _entry(db, await _holding(db, broker, usd), "2", date(2026, 5, 4))
    fake_pricing.yahoo.histories[listing_of(etf)] = [
        (date(2025, 12, 24), Decimal("9"), "EUR"),
        (date(2025, 12, 31), Decimal("10"), "EUR"),
        (date(2026, 1, 30), Decimal("11"), "EUR"),  # a Friday: 31 January is a Saturday
        (date(2026, 5, 29), Decimal("12"), "EUR"),
        (date(2026, 10, 22), Decimal("15"), "EUR"),
    ]
    fake_pricing.yahoo.histories[listing_of(usd)] = [
        (date(2026, 5, 4), Decimal("50"), "USD"),
        (date(2026, 10, 22), Decimal("60"), "USD"),
    ]
    fake_ecb.days = _every_day(date(2025, 12, 1), date(2026, 10, 22), {"USD": Decimal("1.25")})
    asked: list[tuple[str, date]] = []
    real_history = fake_pricing.yahoo.history

    async def history(listing: Any, start: date, end: date) -> Any:
        asked.append((listing.symbol, start))
        return await real_history(listing, start, end)

    fake_pricing.yahoo.history = history  # type: ignore[method-assign]

    pricing = await pricing_service.FACTORY(_svc(db))
    written = (await valuation.backfill(db, pricing, household.id)).written

    # From the week before 31 December, or the week before the first entry if that is later.
    assert sorted(asked) == [("EXW", date(2025, 12, 24)), ("USS", date(2026, 4, 27))]
    assert fake_ecb.calls == ["history"]
    # 31 December to yesterday, every day.
    assert written == (TODAY - date(2025, 12, 31)).days
    expected = {
        date(2025, 12, 31): "100.0000",
        date(2026, 1, 31): "110.0000",
        date(2026, 4, 30): "110.0000",
        date(2026, 5, 31): "200.0000",  # 10 x 12, and 2 x 50 USD at 1.25
        date(2026, 10, 22): "246.0000",  # 10 x 15, and 2 x 60 USD at 1.25
    }
    for day, value in expected.items():
        snap = await _snapshot(db, household, day)
        assert snap is not None, day
        assert snap.value == _d(value), day
        assert snap.missing == 0
    bought = await _snapshot(db, household, date(2026, 5, 4))
    assert bought is not None and bought.added == _d("80.0000")
    assert await _snapshot(db, household, TODAY) is None

    # Run again: the closes are there, so nothing is asked twice.
    asked.clear()
    await valuation.backfill(db, pricing, household.id)
    assert asked == []


async def test_backfill_in_january_reaches_back_30_days_for_the_rolling_figure(
    household: Household,
    db: AsyncSession,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Early in a year, 31 December is less than 30 days back: the backfill starts at today
    less 30 days instead, so "Last 30 days" has its base from the first day (Ruling 37)."""
    from finpanel.modules.investments.pricing import service as pricing_service

    january = date(2027, 1, 10)
    monkeypatch.setattr(valuation, "today", lambda: january)
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "10", date(2026, 11, 2))
    # Closes stored already: the history is asked for nothing.
    await _price(db, etf, date(2026, 12, 7), "10")
    await _price(db, etf, date(2027, 1, 8), "12")
    await _price(db, etf, january, "13", close=False)
    pricing = await pricing_service.FACTORY(_svc(db))
    written = (await valuation.backfill(db, pricing, household.id)).written
    assert written == 30  # 11 December to 9 January
    assert await _snapshot(db, household, date(2026, 12, 10)) is None

    got = await valuation.variation(db, household.id, None, january)
    assert got.last_30_days is not None and got.since_year is not None
    assert (got.last_30_days.base_day, got.last_30_days.change) == (
        date(2026, 12, 11),
        _d("30.0000"),
    )
    assert got.since_year.base_day == date(2026, 12, 31)


async def test_backfill_starts_where_a_listing_without_history_has_a_price(
    household: Household, db: AsyncSession, fake_pricing: FakePricing, fake_ecb: FakeEcb
) -> None:
    """No source has its history: the figures run from the first snapshot instead, and a
    listing never priced at all doesn't hold the others back."""
    from finpanel.modules.investments.pricing import service as pricing_service

    broker = await _account(db, household, "Broker")
    no_history = await _instrument(db, household, "NOH")
    never = await _instrument(db, household, "NEV")
    await _entry(db, await _holding(db, broker, no_history), "1", date(2025, 12, 1))
    await _entry(db, await _holding(db, broker, never), "1", date(2025, 12, 1))
    # Only the latest quotes it has had since 20 October.
    await _price(db, no_history, date(2026, 10, 20), "10", close=False)

    pricing = await pricing_service.FACTORY(_svc(db))
    written = (await valuation.backfill(db, pricing, household.id)).written
    assert written == 3  # 20, 21 and 22 October
    assert await _snapshot(db, household, date(2026, 10, 19)) is None
    first = await _snapshot(db, household, date(2026, 10, 20))
    assert first is not None and (first.value, first.missing) == (_d("10.0000"), 1)
    year = (await valuation.variation(db, household.id, None, TODAY)).since_year
    assert year is not None and year.base_day == date(2026, 10, 20)


async def test_backfill_asks_coingecko_for_no_more_than_a_year(
    household: Household,
    db: AsyncSession,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CoinGecko serves 365 days at most and says nothing when asked for more."""
    from finpanel.modules.investments.pricing import service as pricing_service

    late = date(2026, 12, 30)
    monkeypatch.setattr(valuation, "today", lambda: late)
    broker = await _account(db, household, "Wallet")
    coin = await _instrument(db, household, "EXC", kind="crypto")
    await _entry(db, await _holding(db, broker, coin), "1", date(2025, 6, 1))
    asked: list[date] = []

    async def history(listing: Any, start: date, end: date) -> Any:
        asked.append(start)
        return []

    fake_pricing.coingecko.history = history  # type: ignore[method-assign]
    pricing = await pricing_service.FACTORY(_svc(db))
    await valuation.backfill(db, pricing, household.id)
    assert asked == [late - timedelta(days=364)]


# Entering and leaving the totals (fix round 1)


async def test_a_buy_priced_only_from_the_next_day_counts_as_added_not_as_a_gain(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    held = await _instrument(db, household, "OLD")
    await _entry(db, await _holding(db, broker, held), "1", date(2026, 9, 1))
    await _price(db, held, date(2026, 9, 1), "5")
    new = await _instrument(db, household, "NEW")
    await _entry(db, await _holding(db, broker, new), "2", date(2026, 10, 20))
    await _price(db, new, date(2026, 10, 21), "10")
    await _price(db, new, TODAY, "10", close=False)
    await valuation.write_snapshots(db, household.id, date(2026, 9, 30), date(2026, 10, 22))

    bought = await _snapshot(db, household, date(2026, 10, 20))
    assert bought is not None and (bought.missing, bought.added) == (1, _d("0.0000"))
    priced = await _snapshot(db, household, date(2026, 10, 21))
    assert priced is not None and (priced.missing, priced.added) == (0, _d("20.0000"))

    month = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert month is not None
    assert (month.change, month.added, month.left_out) == (_d("20.0000"), _d("20.0000"), 0)


async def test_a_coin_priced_only_from_yesterday_is_left_out_of_the_change_never_added(
    household: Household, db: AsyncSession
) -> None:
    """Ruling 42: a coin held since before the base day whose prices arrived late (CoinGecko's
    history refused, say) is no deposit. A change compares only the lines priced on both of
    its days, and says how many it left out."""
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "10", date(2026, 8, 1), type_="opening")
    await _price(db, etf, date(2026, 8, 1), "10")
    await _price(db, etf, TODAY, "12", close=False)
    wallet = await _account(db, household, "Wallet")
    coin = await _instrument(db, household, "EXC", kind="crypto")
    await _entry(db, await _holding(db, wallet, coin), "1", date(2026, 9, 1), type_="opening")
    await _price(db, coin, TODAY - timedelta(days=1), "5000")
    await _price(db, coin, TODAY, "5100", close=False)
    await valuation.write_snapshots(db, household.id, date(2026, 9, 1), TODAY - timedelta(1))

    got = await valuation.variation(db, household.id, None, TODAY)
    assert got.last_30_days is not None and got.since_year is not None
    assert (got.last_30_days.base_day, got.since_year.base_day) == (
        date(2026, 9, 23),
        date(2026, 9, 1),
    )
    for change in (got.last_30_days, got.since_year):
        # The ETF alone, 10 x 10 then and 10 x 12 now: the coin is in neither end, and its
        # first price is no money added.
        assert (change.change, change.added, change.pct, change.left_out) == (
            _d("20.0000"),
            _d("0"),
            _d("20.00"),
            1,
        )


async def test_a_never_priced_listing_is_not_counted_as_left_out_of_a_change(
    household: Household, db: AsyncSession
) -> None:
    """A holding with no price today is named by the Worth's ⓘ already: `left_out` counts only
    the holdings unpriced on the base day that are priced now, never one with no price at
    all."""
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "10", date(2026, 8, 1), type_="opening")
    await _price(db, etf, date(2026, 8, 1), "10")
    await _price(db, etf, TODAY, "12", close=False)
    never = await _instrument(db, household, "NEW")
    await _entry(db, await _holding(db, broker, never), "3", date(2026, 8, 1), type_="opening")
    await valuation.write_snapshots(db, household.id, date(2026, 9, 1), TODAY - timedelta(1))

    alone = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert alone is not None
    assert (alone.change, alone.left_out) == (_d("20.0000"), 0)

    # A coin first priced yesterday is still counted: it has a price now, not on the base day.
    wallet = await _account(db, household, "Wallet")
    coin = await _instrument(db, household, "EXC", kind="crypto")
    await _entry(db, await _holding(db, wallet, coin), "1", date(2026, 9, 1), type_="opening")
    await _price(db, coin, TODAY - timedelta(days=1), "5000")
    await _price(db, coin, TODAY, "5100", close=False)
    both = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert both is not None
    assert (both.change, both.left_out) == (_d("20.0000"), 1)


async def test_a_foreign_line_is_valued_at_each_ends_rate_and_a_buy_at_its_days(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    usd = await _instrument(db, household, "USS", kind="stock", currency="USD")
    holding = await _holding(db, broker, usd)
    await _entry(db, holding, "2", date(2026, 9, 1), type_="opening")
    await _entry(db, holding, "1", date(2026, 10, 10))
    await _price(db, usd, date(2026, 9, 23), "10")
    await _price(db, usd, date(2026, 10, 10), "12")
    await _price(db, usd, TODAY, "15", close=False)
    db.add_all(
        [
            FxRate(day=date(2026, 9, 23), currency="USD", per_eur=Decimal("1.25")),
            FxRate(day=date(2026, 10, 10), currency="USD", per_eur=Decimal("2")),
            FxRate(day=TODAY, currency="USD", per_eur=Decimal("1.6")),
        ]
    )
    await db.flush()
    await valuation.write_snapshots(db, household.id, date(2026, 9, 23), date(2026, 9, 23))

    month = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert month is not None and month.base_day == date(2026, 9, 23)
    # 2 x 10 USD at 1.25 then (16), 3 x 15 USD at 1.6 now (28.125). The buy put in 1 x 12 USD
    # at its own day's 2 (6). The market: 6.125 of 16 + 6.
    assert (month.change, month.added, month.pct, month.left_out) == (
        _d("12.1250"),
        _d("6.0000"),
        _d("27.84"),
        0,
    )


async def test_a_childs_buy_in_a_household_account_is_the_childs_change_alone(
    household: Household, db: AsyncSession, family: Family
) -> None:
    await _price(db, family.etf, date(2026, 9, 1), "8")
    await _price(db, family.etf, date(2026, 10, 10), "9")
    await _price(db, family.etf, TODAY, "12", close=False)
    (shared,) = (
        await db.execute(select(Holding).where(Holding.account_id == family.broker.id))
    ).scalars()
    await _entry(db, shared, "4", date(2026, 10, 10), owner=family.child)
    await valuation.write_snapshots(db, household.id, date(2026, 9, 23), TODAY - timedelta(1))

    own = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    # The household's own 5 units, 5 x 8 then and 5 x 12 now: the kid's buy is none of it.
    assert own is not None
    assert (own.change, own.added, own.pct) == (_d("20.0000"), _d("0.0000"), _d("50.00"))

    kid = (await valuation.variation(db, household.id, family.child, TODAY)).last_30_days
    # The kid's 2 + 3 at 8 (40), then 9 at 12 (108); the 4 bought at 9 put in 36.
    assert kid is not None
    assert (kid.change, kid.added, kid.pct) == (_d("68.0000"), _d("36.0000"), _d("42.11"))


async def test_a_line_that_loses_its_rate_leaves_the_totals_as_removed(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    usd = await _instrument(db, household, "USS", kind="stock", currency="USD")
    await _entry(db, await _holding(db, broker, usd), "1", date(2026, 9, 1))
    await _price(db, usd, date(2026, 10, 1), "10")
    # The only rate: it serves a week at most.
    db.add(FxRate(day=date(2026, 10, 1), currency="USD", per_eur=Decimal("1.25")))
    await db.flush()
    last = await valuation.value_on(db, household.id, None, date(2026, 10, 8))
    assert (last.value, last.missing, last.added) == (_d("8.0000"), 0, _d("0.0000"))
    gone = await valuation.value_on(db, household.id, None, date(2026, 10, 9))
    assert (gone.value, gone.missing, gone.added) == (_d("0.0000"), 1, _d("-8.0000"))


async def test_each_day_is_valued_at_that_days_rate(household: Household, db: AsyncSession) -> None:
    broker = await _account(db, household, "Broker")
    usd = await _instrument(db, household, "USS", kind="stock", currency="USD")
    await _entry(db, await _holding(db, broker, usd), "1", date(2026, 9, 1))
    await _price(db, usd, date(2026, 10, 1), "10")
    db.add_all(
        [
            FxRate(day=date(2026, 10, 19), currency="USD", per_eur=Decimal("1.25")),
            FxRate(day=date(2026, 10, 20), currency="USD", per_eur=Decimal("2")),
        ]
    )
    await db.flush()
    await valuation.write_snapshots(db, household.id, date(2026, 10, 19), date(2026, 10, 20))
    first = await _snapshot(db, household, date(2026, 10, 19))
    second = await _snapshot(db, household, date(2026, 10, 20))
    assert first is not None and first.value == _d("8.0000")
    assert second is not None and second.value == _d("5.0000")


async def test_the_last_30_days_never_read_a_frozen_close(
    household: Household, db: AsyncSession, family: Family
) -> None:
    """Ruling 37: the month close keeps its own figure for the plan; the rolling 30 days
    compare with the day's snapshot, the household's as a child's."""
    await _price(db, family.etf, date(2026, 9, 1), "10")
    await valuation.write_snapshots(db, household.id, date(2026, 9, 30), date(2026, 10, 22))
    db.add(
        InvestmentMonthClose(
            household_id=household.id,
            month=date(2026, 9, 1),
            value=Decimal("999"),
            currency="EUR",
        )
    )
    await db.flush()
    kid = (await valuation.variation(db, household.id, family.child, TODAY)).last_30_days
    assert kid is not None and (kid.base_day, kid.change) == (date(2026, 9, 30), _d("0.0000"))
    own = (await valuation.variation(db, household.id, None, TODAY)).last_30_days
    assert own is not None and (own.base_day, own.change) == (date(2026, 9, 30), _d("0.0000"))


async def test_a_from_that_is_not_a_date_fails_the_run(
    app: FastAPI, household: Household, fake_pricing: FakePricing, fake_ecb: FakeEcb
) -> None:
    # Only finpanel queues these: a bad one is a bug, and the run shows failed.
    with pytest.raises(ValueError, match="not a date"):
        await jobs.snapshot(_ctx(app), {"from": "not-a-date"})
    async with app.state.session_factory() as s:
        assert (await s.execute(select(ValuationSnapshot))).first() is None


async def test_snapshot_writes_wait_for_each_other(app: FastAPI, household: Household) -> None:
    """A scheduled run and a recompute never interleave: each write holds the same lock until
    its transaction ends."""
    factory = app.state.session_factory
    async with factory() as holder, factory() as waiter:
        await holder.execute(
            select(func.pg_advisory_xact_lock(func.hashtext("investments.snapshot")))
        )
        await waiter.execute(text("set local lock_timeout = '200ms'"))
        with pytest.raises(DBAPIError):
            await valuation.write_snapshots(waiter, household.id, TODAY, TODAY)
        await waiter.rollback()
        await holder.rollback()


async def test_the_days_the_rates_were_missing_are_valued_again_once_caught_up(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    factory = app.state.session_factory
    async with factory() as s:
        account = await _account(s, household, "Test broker")
        stock = await _instrument(s, household, "USX", kind="stock", currency="USD")
        await _entry(s, await _holding(s, account, stock), "10", date(2026, 10, 1))
        await _price(s, stock, date(2026, 10, 1), "10")
        # The last rate finpanel fetched before the worker stopped.
        s.add(FxRate(day=date(2026, 10, 1), currency="USD", per_eur=Decimal("1.25")))
        await valuation.write_snapshots(s, household.id, date(2026, 10, 1), date(2026, 10, 22))
        await s.commit()
        gap_day = await _snapshot(s, household, date(2026, 10, 15))
        # A week past the last rate the dollar listing drops out: never a made-up figure.
        assert gap_day is not None and (gap_day.value, gap_day.missing) == (_d("0.0000"), 1)

    fake_ecb.days = {
        date(2026, 10, 1) + timedelta(days=n): {"USD": Decimal("1.25")} for n in range(22)
    }
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 9, 10, tzinfo=UTC))
    await jobs.refresh_prices(_ctx(app), {})
    async with factory() as s:
        run = (
            await s.execute(select(JobRun).where(JobRun.job_name == "investments.snapshot"))
        ).scalar_one()
    await jobs.snapshot(_ctx(app), run.payload)

    async with factory() as s:
        gap_day = await _snapshot(s, household, date(2026, 10, 15))
        # 10 units at 10 dollars, at 0.80 euro.
        assert gap_day is not None and (gap_day.value, gap_day.missing) == (_d("80.0000"), 0)


async def test_a_history_that_cannot_be_had_is_a_warning_and_a_count_in_the_result(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    caplog: pytest.LogCaptureFixture,
) -> None:
    factory = app.state.session_factory
    async with factory() as s:
        account = await _account(s, household, "Test broker")
        # The fakes know no history for it, and it was never priced.
        etf = await _instrument(s, household, "NOH")
        await _entry(s, await _holding(s, account, etf), "3", date(2026, 10, 5))
        await s.commit()
    caplog.set_level(logging.INFO, logger="finpanel.investments")
    result = await jobs.snapshot(_ctx(app), {"from": "2026-10-10"})
    assert result["status"] == "ok" and result["history_failed"] == 1
    [record] = [r for r in caplog.records if r.getMessage() == "price history unavailable"]
    assert record.levelno == logging.WARNING
    fields = {k: getattr(record, k, None) for k in ("kind", "symbol", "start", "end")}
    assert fields == {"kind": "etf", "symbol": "NOH", "start": "2026-10-03", "end": "2026-10-23"}
    assert "http" not in caplog.text

    backfilled = await jobs.snapshot(_ctx(app), {"backfill": True})
    assert backfilled["history_failed"] == 1


async def test_rates_the_ecb_cannot_send_for_a_recompute_are_logged_with_the_cause(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    caplog: pytest.LogCaptureFixture,
) -> None:
    factory = app.state.session_factory
    async with factory() as s:
        account = await _account(s, household, "Test broker")
        stock = await _instrument(s, household, "USY", kind="stock", currency="USD")
        await _entry(s, await _holding(s, account, stock), "1", date(2026, 10, 5))
        await _price(s, stock, date(2026, 10, 1), "10")
        await s.commit()

    async def down() -> dict[date, dict[str, Decimal]]:
        raise fx.FxUnavailable("The ECB answered 500")

    fake_ecb.history = down  # type: ignore[method-assign]
    caplog.set_level(logging.WARNING, logger="finpanel.investments")
    await jobs.snapshot(_ctx(app), {"from": "2026-10-10"})
    assert "The ECB answered 500" in [getattr(r, "cause", None) for r in caplog.records]


# Ruling 56: a change of hands recomputes the snapshots, never a closed month


async def test_giving_an_account_to_a_child_recomputes_without_refreezing(
    app: FastAPI,
    household: Household,
    closed_september: Closed,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    from finpanel.modules.investments import service

    factory = app.state.session_factory
    async with factory() as s:
        child = HouseholdChild(household_id=household.id, name="Kiddo")
        s.add(child)
        await s.flush()
        await service.before_owner_changed(s, household.id, closed_september.account.id, child.id)
        account = await s.get(Account, closed_september.account.id)
        assert account is not None
        account.owner_child_id = child.id
        await s.commit()
        queued = (
            (await s.execute(select(JobRun).where(JobRun.job_name == "investments.snapshot")))
            .scalars()
            .all()
        )
        assert [r.payload for r in queued] == [{"from": "2026-08-01", "refreeze": False}]

    assert (await jobs.snapshot(_ctx(app), queued[0].payload))["status"] == "ok"
    async with factory() as s:
        # The household's snapshots no longer hold the account; the child's do.
        month_end = await _snapshot(s, household, date(2026, 9, 30))
        assert month_end is None or month_end.value == _d("0.0000")
        # September stays as it was closed.
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
        assert close.value == _d("100.0000")


async def test_a_failed_recompute_that_never_refreezes_is_redone_without_refreezing(
    app: FastAPI, household: Household
) -> None:
    async with app.state.session_factory() as s:
        s.add_all(
            [
                _run("success", {}, 0),
                _run("failed", {"from": "2026-09-01", "refreeze": False}, 1),
                _run("failed", {"from": "2026-10-02"}, 2),
            ]
        )
        await s.commit()
        assert await jobs._owed(s, TODAY) == (date(2026, 9, 1), date(2026, 10, 2))
        assert await jobs._failed_from(s, TODAY) == date(2026, 9, 1)


async def test_a_waiting_recompute_covers_a_later_one_only_if_it_refreezes_as_much(
    household: Household, db: AsyncSession
) -> None:
    await valuation.queue_from(db, date(2026, 9, 1), refreeze=False)
    # It refreezes: the waiting one doesn't cover it.
    await valuation.queue_from(db, date(2026, 9, 10))
    # Covered by the refreezing one, from as early.
    await valuation.queue_from(db, date(2026, 9, 20), refreeze=False)
    await valuation.queue_from(db, date(2026, 9, 20))
    payloads = (
        (await db.execute(select(JobRun.payload).where(JobRun.job_name == valuation.JOB_NAME)))
        .scalars()
        .all()
    )
    assert sorted(payloads, key=str) == sorted(
        [{"from": "2026-09-01", "refreeze": False}, {"from": "2026-09-10"}], key=str
    )


# Value over time (the Value card, Ruling 61)


def _days_of(history: valuation.History) -> list[date]:
    return [point.day for point in history.points]


async def test_the_history_starts_on_the_kpi_base_and_ends_on_todays_live_value(
    household: Household, db: AsyncSession, ledger_this_year: Instrument
) -> None:
    got = await valuation.variation(db, household.id, None, TODAY)

    year = await valuation.value_history(db, household.id, None, "since_year", TODAY)
    assert (year.currency, year.range, year.step) == ("EUR", "since_year", "day")
    assert year.nominal_start == date(2025, 12, 31)
    days = _days_of(year)
    assert days[0] == date(2025, 12, 31) and days[-1] == TODAY
    assert days == sorted(set(days)) and len(days) == (TODAY - date(2025, 12, 31)).days + 1
    first, last = year.points[0], year.points[-1]
    # 10 x 10 on the base day; 15 x 20 now, at the live quote rather than a stored close.
    assert (first.value, first.put_in) == (_d("100.0000"), _d("0"))
    assert last.value == _d("300.0000")
    # The change is the KPI cell's, to the cent, and the dotted line ends on what it added.
    assert year.change == got.since_year
    assert last.put_in == year.change.added == _d("60.0000")
    by_day = {p.day: p for p in year.points}
    assert by_day[date(2026, 3, 1)].put_in == _d("0")
    assert by_day[date(2026, 3, 2)].put_in == _d("60.0000")

    recent = await valuation.value_history(db, household.id, None, "last_30_days", TODAY)
    assert recent.nominal_start == date(2026, 9, 23)
    assert _days_of(recent)[0] == date(2026, 9, 23) and len(recent.points) == 31
    assert recent.change == got.last_30_days
    assert all(p.put_in == 0 for p in recent.points)

    every = await valuation.value_history(db, household.id, None, "all", TODAY)
    # All: from the owner's first snapshot, which is also its nominal start.
    assert every.nominal_start == _days_of(every)[0] == date(2025, 12, 31)
    assert every.change == got.since_year


async def test_put_in_counts_ledger_flows_only_never_a_holding_priced_late(
    household: Household, db: AsyncSession
) -> None:
    """Ruling 42: a coin whose prices arrive late enters the value, never the money put in."""
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    holding = await _holding(db, broker, etf)
    await _entry(db, holding, "10", date(2026, 8, 1), type_="opening")
    await _entry(db, holding, "2", date(2026, 10, 10))
    await _price(db, etf, date(2026, 8, 1), "10")
    await _price(db, etf, date(2026, 10, 10), "11")
    await _price(db, etf, TODAY, "12", close=False)
    wallet = await _account(db, household, "Wallet")
    coin = await _instrument(db, household, "EXC", kind="crypto")
    await _entry(db, await _holding(db, wallet, coin), "1", date(2026, 9, 1), type_="opening")
    await _price(db, coin, TODAY - timedelta(days=1), "5000")
    await _price(db, coin, TODAY, "5100", close=False)
    await valuation.write_snapshots(db, household.id, date(2026, 9, 1), TODAY - timedelta(1))

    got = await valuation.value_history(db, household.id, None, "last_30_days", TODAY)
    by_day = {p.day: p for p in got.points}
    # The coin is in the value from its first price on...
    assert by_day[TODAY - timedelta(days=2)].value == _d("132.0000")
    assert by_day[TODAY - timedelta(days=1)].value == _d("5132.0000")
    assert got.points[-1].value == _d("5244.0000")
    # ...but only the 2 units bought on 10 October were put in, at that day's 11.
    assert by_day[date(2026, 10, 9)].put_in == _d("0")
    assert by_day[date(2026, 10, 10)].put_in == _d("22.0000")
    assert got.points[-1].put_in == _d("22.0000")
    assert got.change is not None and got.change.added == _d("22.0000")
    assert got.change.left_out == 1


async def test_a_childs_history_is_the_childs_alone(
    household: Household, db: AsyncSession, family: Family
) -> None:
    await _price(db, family.etf, date(2026, 9, 1), "8")
    await _price(db, family.etf, date(2026, 10, 10), "9")
    await _price(db, family.etf, TODAY, "12", close=False)
    (shared,) = (
        await db.execute(select(Holding).where(Holding.account_id == family.broker.id))
    ).scalars()
    await _entry(db, shared, "4", date(2026, 10, 10), owner=family.child)
    await valuation.write_snapshots(db, household.id, date(2026, 9, 23), TODAY - timedelta(1))

    kid = await valuation.value_history(db, household.id, family.child, "last_30_days", TODAY)
    # The kid's 2 + 3 at 8, then 9 at 12; the 4 bought at 9 put in 36.
    assert (kid.points[0].value, kid.points[-1].value) == (_d("40.0000"), _d("108.0000"))
    assert kid.points[-1].put_in == _d("36.0000")
    kid_kpi = (await valuation.variation(db, household.id, family.child, TODAY)).last_30_days
    assert kid.change == kid_kpi

    own = await valuation.value_history(db, household.id, None, "last_30_days", TODAY)
    assert (own.points[0].value, own.points[-1].value) == (_d("40.0000"), _d("60.0000"))
    assert own.points[-1].put_in == _d("0")


async def test_all_past_400_days_keeps_each_weeks_last_snapshot(
    household: Household, db: AsyncSession
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    holding = await _holding(db, broker, etf)
    start = date(2025, 3, 5)  # a Wednesday
    await _entry(db, holding, "1", start, type_="opening")
    await _entry(db, holding, "1", date(2026, 6, 3))
    await _price(db, etf, start, "100")
    await _price(db, etf, TODAY, "100", close=False)
    db.add_all(
        ValuationSnapshot(
            household_id=household.id,
            day=day,
            value=Decimal("100") if day < date(2026, 6, 3) else Decimal("200"),
            currency="EUR",
            added=Decimal(0),
            by_kind={},
            missing=0,
        )
        for day in valuation._days(start, TODAY - timedelta(days=1))
    )
    await db.flush()

    got = await valuation.value_history(db, household.id, None, "all", TODAY)
    assert (got.step, got.nominal_start) == ("week", start)
    days = _days_of(got)
    assert days[0] == start and days[-1] == TODAY and days == sorted(set(days))
    # Between the first point and today: each ISO week's last day (a Sunday), and this week's
    # last snapshot so far (yesterday).
    middle = days[1:-1]
    assert all(d.isoweekday() == 7 for d in middle[:-1])
    assert middle[-1] == TODAY - timedelta(days=1)
    weeks = {d.isocalendar()[:2] for d in middle}
    assert len(weeks) == len(middle)
    # Cumulative, so nothing is lost between two kept days.
    assert got.points[-1].put_in == _d("100.0000")
    assert {p.day: p.put_in for p in got.points}[date(2026, 6, 7)] == _d("100.0000")

    # 400 days or fewer stays daily.
    short = await valuation.value_history(
        db, household.id, None, "all", start + timedelta(days=400)
    )
    assert short.step == "day" and len(short.points) == 401


async def test_no_history_has_no_points_and_day_one_has_todays_alone(
    household: Household, db: AsyncSession
) -> None:
    empty = await valuation.value_history(db, household.id, None, "since_year", TODAY)
    assert (empty.points, empty.change) == ([], None)

    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    await _entry(db, await _holding(db, broker, etf), "3", TODAY)
    await _price(db, etf, TODAY, "10", close=False)
    one = await valuation.value_history(db, household.id, None, "last_30_days", TODAY)
    assert [(p.day, p.value, p.put_in) for p in one.points] == [(TODAY, _d("30.0000"), _d("0"))]
    assert one.change is None and one.nominal_start == date(2026, 9, 23)


async def test_the_history_reads_a_fixed_number_of_queries_whatever_its_length(
    household: Household, db: AsyncSession, engine: AsyncEngine
) -> None:
    broker = await _account(db, household, "Broker")
    etf = await _instrument(db, household, "EXW")
    holding = await _holding(db, broker, etf)
    await _entry(db, holding, "10", date(2025, 12, 1), type_="opening")
    for month in range(1, 10):
        await _entry(db, holding, "1", date(2026, month, 15))
        await _price(db, etf, date(2026, month, 1), str(10 + month))
    await _price(db, etf, TODAY, "20", close=False)
    await valuation.write_snapshots(db, household.id, date(2025, 12, 31), TODAY - timedelta(1))
    statements: list[str] = []

    def capture(_conn: object, _cursor: object, statement: str, *_: object) -> None:
        statements.append(statement)

    counts = []
    ranges: tuple[valuation.Range, ...] = ("last_30_days", "since_year")
    for range_ in ranges:
        statements.clear()
        event.listen(engine.sync_engine, "before_cursor_execute", capture)
        try:
            got = await valuation.value_history(db, household.id, None, range_, TODAY)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", capture)
        counts.append(len(statements))
    assert len(got.points) > 250
    assert counts[0] == counts[1]
