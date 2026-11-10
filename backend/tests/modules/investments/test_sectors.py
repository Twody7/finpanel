"""Sectors: what is kept per listing, when Yahoo is asked (a listing added, the monthly sweep,
the daily catch-up), the setting that turns it off, and the overview's split by sector.

Every test lists `household` before `db`-like fixtures: the household fixture's TRUNCATE waits
on any open transaction. Nothing reaches Yahoo: `fake_pricing` answers. Figures are invented.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import instruments, jobs, sectors, service, valuation
from finpanel.modules.investments.models import (
    Holding,
    Instrument,
    InstrumentSector,
    LedgerEntry,
    Price,
)
from finpanel.modules.investments.pricing.provider import PriceRateLimited, PriceUnavailable
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext
from tests.modules.investments.conftest import FakePricing
from tests.modules.investments.conftest import listing as make_listing

TODAY = date(2026, 10, 23)
NOW = datetime(2026, 10, 23, 16, 0, tzinfo=UTC)
BASE = "/api/v1/investments"


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)
    monkeypatch.setattr(service, "now", lambda: NOW)
    monkeypatch.setattr(sectors, "now", lambda: NOW)


@asynccontextmanager
async def _committed(app: FastAPI) -> AsyncIterator[AsyncSession]:
    async with app.state.session_factory() as s:
        yield s
        await s.commit()


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


async def _add(
    app: FastAPI,
    household: Household,
    *,
    units: str | None = "1",
    day: date = date(2026, 10, 1),
    sold: date | None = None,
    **over: Any,
) -> uuid.UUID:
    """A listing the household holds (`units` bought on `day`, all sold on `sold`), or only
    picked (`units=None`)."""
    async with _committed(app) as s:
        instrument = await instruments.get_or_create_instrument(
            s, household.id, make_listing(**over)
        )
        if units is not None:
            broker = (
                await s.execute(
                    select(Account).where(
                        Account.household_id == household.id,
                        Account.display_name == "Test broker",
                    )
                )
            ).scalar_one_or_none() or await _broker(s, household)
            await _entry(s, broker, instrument, units, day)
            if sold is not None:
                await _entry(s, broker, instrument, f"-{units}", sold)
        return instrument.id


async def _keep(
    app: FastAPI, instrument_id: uuid.UUID, weights: dict[str, str], at: datetime
) -> None:
    async with _committed(app) as s:
        s.add(
            InstrumentSector(
                instrument_id=instrument_id, weights=weights, source="yahoo", fetched_at=at
            )
        )


async def _row(app: FastAPI, instrument_id: uuid.UUID) -> InstrumentSector | None:
    async with app.state.session_factory() as s:
        return (
            await s.execute(
                select(InstrumentSector).where(InstrumentSector.instrument_id == instrument_id)
            )
        ).scalar_one_or_none()


async def _set_on(app: FastAPI, on: bool) -> None:
    async with _committed(app) as s:
        await SettingsService(s, app.state.data_keys).set(sectors.ENABLED_KEY, on, None)


async def _queued(app: FastAPI) -> list[dict[str, Any]]:
    async with app.state.session_factory() as s:
        runs = await s.execute(
            select(JobRun)
            .where(JobRun.job_name == sectors.JOB_NAME, JobRun.status == "queued")
            .order_by(JobRun.created_at)
        )
        return [dict(r.payload) for r in runs.scalars()]


async def _settle(app: FastAPI) -> None:
    async with _committed(app) as s:
        await s.execute(update(JobRun).values(status="success"))


async def _fetch(app: FastAPI, household: Household, fake: FakePricing, **kw: Any) -> Any:
    async with app.state.session_factory() as s:
        return await sectors.fetch(
            s, fake.build(SettingsService(s, app.state.data_keys)), household.id, **kw
        )


# What is kept


async def test_answers_are_kept_and_a_source_that_did_not_answer_keeps_nothing(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    etf = await _add(app, household, symbol="ETF", yahoo_symbol="ETF.DE")
    stock = await _add(app, household, kind="stock", symbol="STK", yahoo_symbol="STK")
    none = await _add(app, household, symbol="NON", yahoo_symbol="NON.DE")
    down = await _add(app, household, symbol="DWN", yahoo_symbol="DWN.DE")
    coin = await _add(
        app,
        household,
        kind="crypto",
        symbol="BTC",
        exchange="CoinGecko",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="bitcoin",
    )
    fake_pricing.yahoo.profiles = {
        "ETF.DE": {"technology": "0.6", "financials": "0.3", "bonds_cash": "0.1"},
        "STK": {"energy": "1"},
        "DWN.DE": PriceUnavailable("Yahoo answered 503"),
    }
    got = await _fetch(app, household, fake_pricing)
    assert (got.found, got.none, got.failed) == (2, 1, 1)
    # A coin is the crypto sector by its kind: Yahoo is never asked about it.
    assert sorted(fake_pricing.yahoo.profiled) == ["DWN.DE", "ETF.DE", "NON.DE", "STK"]

    kept = await _row(app, etf)
    assert kept is not None and kept.source == "yahoo" and kept.fetched_at == NOW
    assert kept.weights == {
        "technology": "0.600000",
        "financials": "0.300000",
        "bonds_cash": "0.100000",
    }
    assert (await _row(app, stock)).weights == {"energy": "1.000000"}  # type: ignore[union-attr]
    # Nothing on it is an answer: unknown, asked again when it is due.
    assert (await _row(app, none)).weights == {"unknown": "1.000000"}  # type: ignore[union-attr]
    assert await _row(app, down) is None
    assert await _row(app, coin) is None


async def test_the_sweep_asks_again_a_fund_after_a_month_and_a_share_after_a_quarter(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    ages = {
        "FRESH.DE": ("etf", 20),
        "MONTH.DE": ("etf", 28),
        "FUND.DE": ("fund", 28),
        "SHARE": ("stock", 60),
        "OLDSHARE": ("stock", 89),
        # A share Yahoo had nothing on is asked again each month, as the page says.
        "UNKSHARE": ("stock", 28),
    }
    for symbol, (kind, days) in ages.items():
        added = await _add(
            app, household, kind=kind, symbol=symbol.split(".")[0], yahoo_symbol=symbol
        )
        weights = {"unknown": "1"} if symbol == "UNKSHARE" else {"energy": "1"}
        await _keep(app, added, weights, NOW - timedelta(days=days))
    await _add(app, household, symbol="NEW", yahoo_symbol="NEW.DE")
    fake_pricing.yahoo.profiles = {s: {"utilities": "1"} for s in [*ages, "NEW.DE"]}

    await _fetch(app, household, fake_pricing)
    assert sorted(fake_pricing.yahoo.profiled) == [
        "FUND.DE",
        "MONTH.DE",
        "NEW.DE",
        "OLDSHARE",
        "UNKSHARE",
    ]

    # The daily catch-up asks only for those with nothing kept.
    fake_pricing.yahoo.profiled.clear()
    await _add(app, household, symbol="LATE", yahoo_symbol="LATE.DE")
    fake_pricing.yahoo.profiles["LATE.DE"] = {"energy": "1"}
    await _fetch(app, household, fake_pricing, missing_only=True)
    assert fake_pricing.yahoo.profiled == ["LATE.DE"]


async def test_only_listings_held_or_sold_lately_are_asked_about(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    await _add(app, household, symbol="HELD", yahoo_symbol="HELD.DE")
    await _add(app, household, symbol="LATE", yahoo_symbol="LATE.DE", sold=date(2026, 10, 10))
    await _add(
        app,
        household,
        symbol="GONE",
        yahoo_symbol="GONE.DE",
        day=date(2026, 1, 5),
        sold=date(2026, 2, 1),
    )
    await _add(app, household, units=None, symbol="PICK", yahoo_symbol="PICK.DE")
    await _fetch(app, household, fake_pricing)
    assert sorted(fake_pricing.yahoo.profiled) == ["HELD.DE", "LATE.DE"]
    fake_pricing.yahoo.profiled.clear()
    await _fetch(app, household, fake_pricing, missing_only=True)
    assert fake_pricing.yahoo.profiled == []


async def test_a_listing_sold_long_ago_is_never_asked_even_when_its_row_is_old(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    gone = await _add(
        app,
        household,
        symbol="GONE",
        yahoo_symbol="GONE.DE",
        day=date(2026, 1, 5),
        sold=date(2026, 2, 1),
    )
    await _keep(app, gone, {"energy": "1"}, NOW - timedelta(days=200))
    await jobs.fetch_sectors(_ctx(app), {})
    await jobs.fetch_sectors(_ctx(app), {"instrument_id": str(uuid.uuid4())})
    assert fake_pricing.yahoo.profiled == []


async def test_one_run_looks_up_every_listing_still_without_sectors_and_the_rest_ask_nothing(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    """A broker import queues one run per listing: the first does them all, in one
    handshake with Yahoo, and the runs after it find nothing to ask."""
    ids = [await _add(app, household, symbol=f"Q{i}", yahoo_symbol=f"Q{i}.DE") for i in range(3)]
    async with _committed(app) as s:
        settings = SettingsService(s, app.state.data_keys)
        for instrument_id in ids:
            await sectors.queue_fetch(s, settings, household.id, instrument_id)
    queued = await _queued(app)
    assert queued == [{"instrument_id": str(i)} for i in ids]
    fake_pricing.yahoo.profiles = {f"Q{i}.DE": {"energy": "1"} for i in range(3)}
    first = await jobs.fetch_sectors(_ctx(app), queued[0])
    assert first["found"] == 3
    assert sorted(fake_pricing.yahoo.profiled) == ["Q0.DE", "Q1.DE", "Q2.DE"]
    for payload in queued[1:]:
        assert (await jobs.fetch_sectors(_ctx(app), payload))["found"] == 0
    assert len(fake_pricing.yahoo.profiled) == 3


async def test_a_lookup_writes_its_rows_update_time(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    old = await _add(app, household, symbol="OLD", yahoo_symbol="OLD.DE")
    await _keep(app, old, {"energy": "1"}, NOW - timedelta(days=40))
    long_ago = datetime(2020, 1, 1, tzinfo=UTC)
    async with _committed(app) as s:
        await s.execute(update(InstrumentSector).values(updated_at=long_ago))
    fake_pricing.yahoo.profiles = {"OLD.DE": {"utilities": "1"}}
    await _fetch(app, household, fake_pricing)
    row = await _row(app, old)
    assert row is not None and row.weights == {"utilities": "1.000000"}
    assert row.updated_at > long_ago


async def test_the_daily_catch_up_stops_once_yahoo_says_too_many(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """finpanel keeps one household, but the run walks them all: once Yahoo says too many,
    the next is not asked (here the same household twice, so a second ask would show)."""

    async def twice(session: AsyncSession) -> list[uuid.UUID]:
        return [household.id, household.id]

    await _add(app, household, symbol="ONE", yahoo_symbol="ONE.DE")
    fake_pricing.yahoo.profiles = {"ONE.DE": PriceRateLimited(60)}
    monkeypatch.setattr(jobs, "_households", twice)
    assert (await jobs.snapshot(_ctx(app), {}))["status"] == "ok"
    assert fake_pricing.yahoo.profiled == ["ONE.DE"]
    assert (await jobs.fetch_sectors(_ctx(app), {}))["failed"] == 1
    assert fake_pricing.yahoo.profiled == ["ONE.DE", "ONE.DE"]


async def test_a_bug_in_one_lookup_lets_the_others_finish_then_fails_the_run(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    for i in range(3):
        await _add(app, household, symbol=f"B{i}", yahoo_symbol=f"B{i}.DE")
    # The bug comes at once, while the other two are still waiting on Yahoo.
    fake_pricing.yahoo.profile_delays = {"B1.DE": 0.05, "B2.DE": 0.05}
    fake_pricing.yahoo.profiles = {"B0.DE": RuntimeError("a bug")}
    with pytest.raises(RuntimeError, match="a bug"):
        await _fetch(app, household, fake_pricing)
    # Every lookup had ended when the run failed: none was left in flight.
    assert fake_pricing.yahoo.in_flight == 0
    assert len(fake_pricing.yahoo.profiled) == 3


async def test_a_refused_lookup_keeps_the_old_row(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    old = await _add(app, household, symbol="OLD", yahoo_symbol="OLD.DE")
    then = NOW - timedelta(days=40)
    await _keep(app, old, {"energy": "1"}, then)
    fake_pricing.yahoo.profiles = {"OLD.DE": PriceUnavailable("Yahoo answered 500")}
    assert (await _fetch(app, household, fake_pricing)).failed == 1
    row = await _row(app, old)
    assert row is not None and row.weights == {"energy": "1"} and row.fetched_at == then


async def test_yahoo_saying_too_many_stops_the_run_and_keeps_every_row(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    ids = [await _add(app, household, symbol=f"R{i}", yahoo_symbol=f"R{i}.DE") for i in range(6)]
    await _keep(app, ids[0], {"energy": "1"}, NOW - timedelta(days=40))
    fake_pricing.yahoo.profiles = {"R0.DE": PriceRateLimited(60)}
    got = await _fetch(app, household, fake_pricing)
    assert got.limited is True
    # The first said so while three more were in flight: those answers are kept, the rest
    # wait for the next run, and the one refused keeps its row.
    assert fake_pricing.yahoo.profiled == ["R0.DE", "R1.DE", "R2.DE", "R3.DE"]
    assert (await _row(app, ids[0])).weights == {"energy": "1"}  # type: ignore[union-attr]
    assert [await _row(app, i) is None for i in ids[4:]] == [True, True]


async def test_at_most_four_are_asked_at_once(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    for i in range(9):
        await _add(app, household, symbol=f"C{i}", yahoo_symbol=f"C{i}.DE")
    fake_pricing.yahoo.profile_delay = 0.02
    got = await _fetch(app, household, fake_pricing)
    assert got.none == 9
    assert fake_pricing.yahoo.most_in_flight == sectors.CONCURRENCY == 4


# The job, the setting and the queue


def test_looking_up_sectors_is_an_admin_setting_on_by_default_beside_logos() -> None:
    from finpanel.core.registry import settings_registry
    from finpanel.modules.investments.logos import service as logos

    desc = settings_registry.get(sectors.ENABLED_KEY)
    assert sectors.ENABLED_KEY == "investments.fetch_sectors"
    assert (desc.type, desc.default, desc.internal) == ("boolean", True, False)
    assert desc.label_key == "settings.pricing.fetch_sectors"
    assert desc.group == settings_registry.get(logos.ENABLED_KEY).group


def test_the_job_sweeps_monthly() -> None:
    from finpanel.core.registry import job_registry

    jobs.register()
    desc = job_registry.get(sectors.JOB_NAME)
    assert desc.trigger["trigger"] == "cron" and desc.trigger["day"] == 1
    assert desc.schedule is None


async def test_a_listings_run_asks_what_has_none_and_the_sweep_what_is_due(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    # Picked, not bought yet: the run that names it still asks about it.
    one = await _add(app, household, units=None, symbol="ONE", yahoo_symbol="ONE.DE")
    stale = await _add(app, household, symbol="TWO", yahoo_symbol="TWO.DE")
    await _keep(app, stale, {"energy": "1"}, NOW - timedelta(days=40))
    fake_pricing.yahoo.profiles = {"ONE.DE": {"energy": "1"}, "TWO.DE": {"energy": "1"}}
    result = await jobs.fetch_sectors(_ctx(app), {"instrument_id": str(one)})
    assert result == {"status": "ok", "found": 1, "none": 0, "failed": 0}
    # Kept a month ago: the monthly run's, not this one's.
    assert fake_pricing.yahoo.profiled == ["ONE.DE"]
    assert (await jobs.fetch_sectors(_ctx(app), {}))["found"] == 1
    assert fake_pricing.yahoo.profiled == ["ONE.DE", "TWO.DE"]


async def test_a_queued_lookup_for_something_that_is_not_an_id_fails_its_run(
    app: FastAPI, household: Household
) -> None:
    with pytest.raises(ValueError, match="not an id"):
        await jobs.fetch_sectors(_ctx(app), {"instrument_id": "nope"})


async def test_with_the_setting_off_the_job_asks_nothing(
    app: FastAPI, household: Household, fake_pricing: FakePricing
) -> None:
    await _add(app, household, symbol="ONE", yahoo_symbol="ONE.DE")
    await _set_on(app, False)
    assert await jobs.fetch_sectors(_ctx(app), {}) == {"status": "ok", "off": True}
    assert fake_pricing.yahoo.profiled == []


@pytest.mark.parametrize("on", [True, False])
async def test_the_daily_run_looks_up_listings_with_none_kept_unless_off(
    app: FastAPI, household: Household, fake_pricing: FakePricing, fake_ecb: Any, on: bool
) -> None:
    if not on:
        await _set_on(app, False)
    fresh = await _add(app, household, symbol="NEW", yahoo_symbol="NEW.DE")
    old = await _add(app, household, symbol="OLD", yahoo_symbol="OLD.DE")
    await _keep(app, old, {"energy": "1"}, NOW - timedelta(days=200))
    fake_pricing.yahoo.profiles = {"NEW.DE": {"energy": "1"}, "OLD.DE": {"energy": "1"}}
    assert (await jobs.snapshot(_ctx(app), {}))["status"] == "ok"
    # Only what has none: the stale one waits for the monthly sweep.
    assert fake_pricing.yahoo.profiled == (["NEW.DE"] if on else [])
    assert (await _row(app, fresh) is not None) is on


async def test_a_sector_failure_never_fails_the_daily_run(
    app: FastAPI, household: Household, fake_pricing: FakePricing, fake_ecb: Any
) -> None:
    await _add(app, household, symbol="BAD", yahoo_symbol="BAD.DE")
    fake_pricing.yahoo.profiles = {"BAD.DE": RuntimeError("a bug")}
    assert (await jobs.snapshot(_ctx(app), {}))["status"] == "ok"


def _body(**over: Any) -> dict[str, Any]:
    item = make_listing(**over)
    return {
        "kind": item.kind,
        "name": item.name,
        "symbol": item.symbol,
        "exchange": item.exchange,
        "currency": item.currency,
        "isin": item.isin,
        "yahoo_symbol": item.yahoo_symbol,
        "av_symbol": item.av_symbol,
        "coingecko_id": item.coingecko_id,
    }


async def test_adding_a_listing_queues_its_lookup_and_never_asks_yahoo_itself(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, fake_pricing: FakePricing
) -> None:
    fake_pricing.alpha_vantage_key = False
    fake_pricing.yahoo.profiles = {"ABC.DE": {"energy": "1"}}
    h = await _csrf(logged_in)
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=h)
    assert r.status_code == 200, r.text
    added = r.json()["id"]
    assert fake_pricing.yahoo.profiled == []
    assert await _queued(app) == [{"instrument_id": added}]
    # Picked again before the worker ran: one lookup is waiting already.
    await logged_in.post(f"{BASE}/instruments", json=_body(), headers=h)
    assert await _queued(app) == [{"instrument_id": added}]

    # Once kept, adding it again queues nothing.
    await jobs.fetch_sectors(_ctx(app), {"instrument_id": added})
    await _settle(app)
    await logged_in.post(f"{BASE}/instruments", json=_body(), headers=h)
    assert await _queued(app) == []

    # A coin is never looked up.
    coin = _body(
        kind="crypto",
        symbol="BTC",
        exchange="CoinGecko",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="bitcoin",
    )
    assert (await logged_in.post(f"{BASE}/instruments", json=coin, headers=h)).status_code == 200
    assert await _queued(app) == []

    # Off: nothing is queued.
    await _set_on(app, False)
    other = _body(symbol="OFF", yahoo_symbol="OFF.DE")
    assert (await logged_in.post(f"{BASE}/instruments", json=other, headers=h)).status_code == 200
    assert await _queued(app) == []


async def test_a_relist_queues_the_new_listings_lookup(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, fake_pricing: FakePricing
) -> None:
    fake_pricing.alpha_vantage_key = False
    async with _committed(app) as s:
        broker = await _broker(s, household)
        old = await _instrument(s, household, "OLDL")
        await _entry(s, broker, old, "2", date(2026, 9, 1))
    await _settle(app)
    other = _body(
        name="Example (Amsterdam)",
        symbol="NEWL",
        exchange="AMS",
        yahoo_symbol="NEWL.AS",
        av_symbol=None,
    )
    r = await logged_in.post(
        f"{BASE}/holdings/relist",
        json={"instrument_id": str(old.id), "listing": other},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    assert await _queued(app) == [{"instrument_id": r.json()["id"]}]


# The overview


async def _broker(
    s: AsyncSession,
    household: Household,
    *,
    owner: uuid.UUID | None = None,
    name: str = "Test broker",
) -> Account:
    account = await banking.create_manual_account(
        s,
        household_id=household.id,
        actor_id=uuid.uuid4(),
        display_name=name,
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("0"),
    )
    account.owner_child_id = owner
    await s.flush()
    return account


async def _instrument(
    s: AsyncSession, household: Household, symbol: str, *, kind: str = "etf"
) -> Instrument:
    instrument = Instrument(
        household_id=household.id,
        kind=kind,
        name=f"Example {symbol}",
        symbol=symbol,
        exchange="CoinGecko" if kind == "crypto" else "AMS",
        currency="EUR",
        yahoo_symbol=None if kind == "crypto" else f"{symbol}.AS",
        coingecko_id=f"coin-{symbol.lower()}" if kind == "crypto" else None,
    )
    s.add(instrument)
    await s.flush()
    return instrument


async def _entry(
    s: AsyncSession, account: Account, instrument: Instrument, units: str, day: date
) -> None:
    holding = (
        await s.execute(
            select(Holding).where(
                Holding.account_id == account.id, Holding.instrument_id == instrument.id
            )
        )
    ).scalar_one_or_none()
    if holding is None:
        holding = Holding(account_id=account.id, instrument_id=instrument.id, source="manual")
        s.add(holding)
        await s.flush()
    s.add(
        LedgerEntry(
            holding_id=holding.id,
            day=day,
            type="buy" if Decimal(units) > 0 else "sell",
            units=Decimal(units),
            source="manual",
        )
    )
    await s.flush()


async def _price(s: AsyncSession, instrument: Instrument, price: str) -> None:
    s.add(
        Price(
            instrument_id=instrument.id,
            as_of=datetime.combine(TODAY, time(15), UTC),
            day=TODAY,
            price=Decimal(price),
            currency="EUR",
            provider="yahoo",
            is_close=False,
        )
    )
    await s.flush()


def _sector_row(instrument: Instrument, weights: dict[str, str]) -> InstrumentSector:
    return InstrumentSector(
        instrument_id=instrument.id, weights=weights, source="yahoo", fetched_at=NOW
    )


@pytest.fixture
async def held(app: FastAPI, household: Household) -> dict[str, Any]:
    """An ETF (200: technology, financials, bonds and cash), a share (50: technology), a coin
    (100), an ETF with nothing kept (30), one never priced, one sold out (a row kept), and a
    child's account holding the first ETF too (5 units, 500)."""
    async with _committed(app) as s:
        broker = await _broker(s, household)
        etf = await _instrument(s, household, "SECT")
        share = await _instrument(s, household, "SHR", kind="stock")
        coin = await _instrument(s, household, "CNA", kind="crypto")
        unknown = await _instrument(s, household, "UNK")
        never = await _instrument(s, household, "NOP")
        sold = await _instrument(s, household, "OLD")
        await _entry(s, broker, etf, "2", date(2026, 9, 1))
        await _entry(s, broker, share, "1", date(2026, 9, 1))
        await _entry(s, broker, coin, "0.01", date(2026, 9, 1))
        await _entry(s, broker, unknown, "3", date(2026, 9, 1))
        await _entry(s, broker, never, "3", date(2026, 9, 1))
        await _entry(s, broker, sold, "1", date(2026, 10, 1))
        await _entry(s, broker, sold, "-1", date(2026, 10, 10))
        for instrument, price in (
            (etf, "100"),
            (share, "50"),
            (coin, "10000"),
            (unknown, "10"),
            (sold, "70"),
        ):
            await _price(s, instrument, price)
        s.add(_sector_row(etf, {"technology": "0.6", "financials": "0.3", "bonds_cash": "0.1"}))
        s.add(_sector_row(share, {"technology": "1"}))
        s.add(_sector_row(sold, {"energy": "1"}))
        child = HouseholdChild(household_id=household.id, name="Kiddo")
        s.add(child)
        await s.flush()
        childs = await _broker(s, household, owner=child.id, name="Kiddo savings")
        await _entry(s, childs, etf, "5", date(2026, 9, 2))
        return {
            "etf": etf.id,
            "share": share.id,
            "coin": coin.id,
            "unknown": unknown.id,
            "child": child.id,
        }


async def test_the_overview_splits_the_worth_by_sector_largest_first(
    logged_in: httpx.AsyncClient, held: dict[str, Any]
) -> None:
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert body["worth"] == "380.0000"
    assert body["by_sector"] == [
        {
            "sector": "technology",
            "value": "170.0000",
            "pct": "44.74",
            "instrument_ids": [str(held["etf"]), str(held["share"])],
        },
        {
            "sector": "crypto",
            "value": "100.0000",
            "pct": "26.32",
            "instrument_ids": [str(held["coin"])],
        },
        {
            "sector": "financials",
            "value": "60.0000",
            "pct": "15.79",
            "instrument_ids": [str(held["etf"])],
        },
        {
            "sector": "unknown",
            "value": "30.0000",
            "pct": "7.89",
            "instrument_ids": [str(held["unknown"])],
        },
        {
            "sector": "bonds_cash",
            "value": "20.0000",
            "pct": "5.26",
            "instrument_ids": [str(held["etf"])],
        },
    ]
    assert sum(Decimal(s["value"]) for s in body["by_sector"]) == Decimal(body["worth"])
    assert body["sectors_pending"] is False


async def test_a_childs_overview_splits_only_its_own_units(
    logged_in: httpx.AsyncClient, held: dict[str, Any]
) -> None:
    body = (await logged_in.get(f"{BASE}/overview", params={"owner": str(held["child"])})).json()
    assert body["worth"] == "500.0000"
    assert [(s["sector"], s["value"]) for s in body["by_sector"]] == [
        ("technology", "300.0000"),
        ("financials", "150.0000"),
        ("bonds_cash", "50.0000"),
    ]


async def test_with_the_setting_off_the_overview_has_no_sectors(
    app: FastAPI, logged_in: httpx.AsyncClient, held: dict[str, Any]
) -> None:
    async with _committed(app) as s:
        await jobs_enqueue(s, {"instrument_id": str(held["unknown"])})
    await _set_on(app, False)
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert body["by_sector"] == [] and body["sectors_pending"] is False


async def jobs_enqueue(s: AsyncSession, payload: dict[str, Any]) -> None:
    from finpanel.modules.jobs import service as jobs_service

    jobs.register()
    await jobs_service.enqueue(s, sectors.JOB_NAME, payload)


async def test_sectors_are_pending_while_a_lookup_waits_for_a_line_with_none_kept(
    app: FastAPI, logged_in: httpx.AsyncClient, held: dict[str, Any]
) -> None:
    async with _committed(app) as s:
        await jobs_enqueue(s, {})
    assert (await logged_in.get(f"{BASE}/overview")).json()["sectors_pending"] is True
    async with _committed(app) as s:
        s.add(
            InstrumentSector(
                instrument_id=held["unknown"],
                weights={"energy": "1"},
                source="yahoo",
                fetched_at=NOW,
            )
        )
    # Every line has its sectors: nothing is waited for, whatever is queued.
    assert (await logged_in.get(f"{BASE}/overview")).json()["sectors_pending"] is False


def test_the_split_puts_the_rounding_on_the_largest_slice_so_it_adds_up_to_the_worth() -> None:
    a, b = uuid.uuid4(), uuid.uuid4()
    lines = [
        sectors.Valued(a, "etf", Decimal("1.0003")),
        sectors.Valued(b, "stock", Decimal("0.33333")),
    ]
    weights = {
        a: {"technology": Decimal("0.5"), "energy": Decimal("0.5")},
        b: {"energy": Decimal("1")},
    }
    # Each rounds up (0.83348, 0.50015): 0.0001 more than the worth, taken off the largest.
    worth = Decimal("1.3336")
    out = sectors.split(lines, weights, worth)
    assert [(s.sector, s.value) for s in out] == [
        ("energy", Decimal("0.8334")),
        ("technology", Decimal("0.5002")),
    ]
    assert sum(s.value for s in out) == worth
    assert sum(s.pct for s in out) == Decimal("100.00")
    assert out[0].instrument_ids == [a, b]


def test_the_split_of_nothing_is_empty() -> None:
    assert sectors.split([], {}, Decimal("0")) == []
    one = uuid.uuid4()
    assert sectors.split([sectors.Valued(one, "etf", Decimal("0"))], {}, Decimal("0")) == []


def test_a_coin_is_crypto_and_a_line_with_nothing_kept_is_unknown() -> None:
    coin, other, etf = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    out = sectors.split(
        [
            sectors.Valued(coin, "crypto", Decimal("10")),
            sectors.Valued(other, "other", Decimal("5")),
            sectors.Valued(etf, "etf", Decimal("2")),
        ],
        # A coin's row, if one were kept, never counts: its kind decides.
        {coin: {"energy": Decimal("1")}},
        Decimal("17"),
    )
    assert [(s.sector, s.value, s.instrument_ids) for s in out] == [
        ("crypto", Decimal("10.0000"), [coin]),
        ("unknown", Decimal("7.0000"), [other, etf]),
    ]


def test_the_schemas_sector_keys_are_the_ports() -> None:
    from typing import get_args

    from finpanel.modules.investments.pricing.provider import SECTORS
    from finpanel.modules.investments.schemas import SectorKey

    assert get_args(SectorKey) == SECTORS
