"""Instruments, the price refresh and its job, and staleness. Sources are fakes (conftest.py)."""

from __future__ import annotations

import base64
import logging
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household
from finpanel.modules.investments import fx, instruments, jobs, prices
from finpanel.modules.investments.models import FxRate, Holding, Instrument, LedgerEntry, Price
from finpanel.modules.investments.prices import RefreshResult
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.investments.pricing.coingecko import CoinGeckoSource
from finpanel.modules.investments.pricing.provider import PriceRateLimited
from finpanel.modules.investments.pricing.service import USAGE_KEY, Pricing
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.worker.runner import JobContext
from tests.conftest import MASTER_KEY
from tests.modules.investments.conftest import FakeEcb, FakePricing, listing

NOW = datetime(2026, 10, 23, 15, 30, tzinfo=UTC)  # a Friday


@pytest.fixture
def svc(db: AsyncSession) -> SettingsService:
    return SettingsService(db, DataKeyProvider(base64.b64decode(MASTER_KEY)))


async def _hold(db: AsyncSession, household: Household, *held: Instrument) -> None:
    """Something holds these: the refresh only asks for instruments that are held."""
    account = Account(
        household_id=household.id,
        kind="manual",
        manual_kind="broker_cash",
        display_name=f"Test broker {len(held)}",
        currency="EUR",
    )
    db.add(account)
    await db.flush()
    for instrument in held:
        holding = Holding(account_id=account.id, instrument_id=instrument.id, source="manual")
        db.add(holding)
        await db.flush()
        db.add(
            LedgerEntry(
                holding_id=holding.id,
                day=date(2026, 10, 1),
                type="buy",
                units=Decimal(1),
                source="manual",
            )
        )
    await db.flush()


async def _three(db: AsyncSession, household: Household) -> list[Instrument]:
    out = []
    for sym in ("AAA", "BBB", "CCC"):
        out.append(
            await instruments.get_or_create_instrument(
                db,
                household.id,
                listing(symbol=sym, yahoo_symbol=f"{sym}.DE", av_symbol=f"{sym}.DEX"),
            )
        )
    await _hold(db, household, *out)
    return out


async def test_get_or_create_instrument_is_idempotent(
    household: Household, db: AsyncSession
) -> None:
    item = listing(isin="IE00AAAA0001")
    first = await instruments.get_or_create_instrument(db, household.id, item)
    second = await instruments.get_or_create_instrument(db, household.id, item)
    assert first.id == second.id
    assert instruments.listing_of(first) == item
    count = (await db.execute(select(func.count()).select_from(Instrument))).scalar_one()
    assert count == 1


async def test_refresh_keeps_what_it_priced_when_the_provider_runs_out_midway(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    a, b, c = await _three(db, household)
    fake_pricing.alpha_vantage.default_price = Decimal("10")
    # The third Alpha Vantage request hits its limit; Yahoo knows nothing of it.
    fake_pricing.alpha_vantage.raise_on["latest"] = [None, None, PriceRateLimited(1)]
    old = Price(
        instrument_id=c.id,
        as_of=NOW - timedelta(days=1),
        day=NOW.date() - timedelta(days=1),
        price=Decimal("7"),
        currency="EUR",
        provider="yahoo",
        is_close=False,
    )
    db.add(old)
    await db.flush()

    pricing = await fake_pricing_factory(svc)
    result = await prices.refresh(db, pricing, household.id)

    assert result == RefreshResult(refreshed=2, failed=1)
    latest = await prices.latest_prices(db, [a.id, b.id, c.id])
    assert latest[a.id].price == Decimal("10")
    assert latest[b.id].price == Decimal("10")
    assert latest[c.id].price == Decimal("7")


async def fake_pricing_factory(svc: SettingsService) -> Any:
    from finpanel.modules.investments.pricing import service

    return await service.FACTORY(svc)


async def test_a_second_quote_the_same_day_replaces_the_first(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    (a,) = (await _three(db, household))[:1]
    pricing = await fake_pricing_factory(svc)
    fake_pricing.alpha_vantage.default_price = Decimal("10")
    fake_pricing.alpha_vantage.as_of = datetime(2026, 10, 23, 9, 0, tzinfo=UTC)
    await prices.refresh(db, pricing, household.id)
    fake_pricing.alpha_vantage.default_price = Decimal("11.5")
    fake_pricing.alpha_vantage.as_of = datetime(2026, 10, 23, 13, 0, tzinfo=UTC)
    await prices.refresh(db, pricing, household.id)

    rows = (await db.execute(select(Price).where(Price.instrument_id == a.id))).scalars().all()
    assert [(r.price, r.is_close, r.day) for r in rows] == [
        (Decimal("11.5"), False, date(2026, 10, 23))
    ]
    assert rows[0].as_of == datetime(2026, 10, 23, 13, 0, tzinfo=UTC)


async def test_price_on_takes_the_newest_row_up_to_the_day_and_a_close_wins_its_day(
    household: Household, db: AsyncSession
) -> None:
    (a,) = (await _three(db, household))[:1]
    for day, price, close in [
        (date(2026, 10, 20), "1", True),
        (date(2026, 10, 22), "2", False),
        (date(2026, 10, 22), "3", True),
    ]:
        db.add(
            Price(
                instrument_id=a.id,
                as_of=datetime.combine(day, datetime.min.time(), UTC),
                day=day,
                price=Decimal(price),
                currency="EUR",
                provider="yahoo",
                is_close=close,
            )
        )
    await db.flush()
    assert (await prices.price_on(db, a.id, date(2026, 10, 21))).price == Decimal("1")  # type: ignore[union-attr]
    assert (await prices.price_on(db, a.id, date(2026, 10, 25))).price == Decimal("3")  # type: ignore[union-attr]
    assert await prices.price_on(db, a.id, date(2026, 10, 19)) is None


async def test_days_before_reads_only_each_listings_own_week(
    household: Household, db: AsyncSession
) -> None:
    """A line priced weeks ago (its source failing) never widens what the others read: each
    listing's rows are read from its own latest day back, not from the oldest line's."""
    fresh, old = (await _three(db, household))[:2]
    today = date(2026, 10, 23)

    def price(instrument: Instrument, day: date, amount: str) -> Price:
        return Price(
            instrument_id=instrument.id,
            as_of=datetime.combine(day, datetime.min.time(), UTC),
            day=day,
            price=Decimal(amount),
            currency="EUR",
            provider="history",
            is_close=True,
        )

    db.add_all([price(fresh, today - timedelta(days=n), str(100 + n)) for n in range(31)])
    db.add_all([price(old, today - timedelta(days=n), str(50 + n)) for n in range(20, 26)])
    await db.flush()
    latest = await prices.latest_prices(db, [fresh.id, old.id])

    read: list[Any] = []

    def capture(state: Any) -> None:
        if state.is_select:
            read.append(state.statement)

    event.listen(db.sync_session, "do_orm_execute", capture)
    try:
        before = await prices.days_before(db, latest)
    finally:
        event.remove(db.sync_session, "do_orm_execute", capture)

    assert {i: row.price for i, row in before.items()} == {
        fresh.id: Decimal("101"),
        old.id: Decimal("71"),
    }
    (statement,) = read
    rows = (await db.execute(statement)).scalars().all()
    # The fresh listing's 7 days before today, and the old one's 5 rows in the week before its
    # own latest day: never the fresh listing's month back to the old one's day.
    assert len(rows) == 12


async def test_fetch_history_stores_closes_and_is_repeatable(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    (a,) = (await _three(db, household))[:1]
    fake_pricing.yahoo.histories[instruments.listing_of(a)] = [
        (date(2026, 10, 21), Decimal("5"), "EUR"),
        (date(2026, 10, 22), Decimal("6"), "EUR"),
    ]
    pricing = await fake_pricing_factory(svc)
    assert await prices.fetch_history(db, pricing, a, date(2026, 10, 21)) == 2
    assert await prices.fetch_history(db, pricing, a, date(2026, 10, 21)) == 2
    count = (await db.execute(select(func.count()).select_from(Price))).scalar_one()
    assert count == 2
    got = await prices.price_on(db, a.id, date(2026, 10, 22))
    assert got is not None and got.is_close and got.price == Decimal("6")


async def test_a_history_close_that_is_no_price_is_skipped(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    (a,) = (await _three(db, household))[:1]
    fake_pricing.yahoo.histories[instruments.listing_of(a)] = [
        (date(2026, 10, 20), Decimal("0"), "EUR"),
        (date(2026, 10, 21), Decimal("5"), "EUR"),
    ]
    pricing = await fake_pricing_factory(svc)
    # The table refuses a price of nothing (price_price_ck): one bad day never fails the rest.
    assert await prices.fetch_history(db, pricing, a, date(2026, 10, 20)) == 1
    days = (await db.execute(select(Price.day))).scalars().all()
    assert days == [date(2026, 10, 21)]


async def test_a_history_fetch_stores_no_close_for_today_so_later_quotes_win(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """Today's bar is still moving: stored as a close it would beat every later quote that day
    (a close wins on its day), up to a month-end's frozen value."""
    (a,) = (await _three(db, household))[:1]
    now = datetime.now(UTC)
    today, yesterday = now.date(), now.date() - timedelta(days=1)
    fake_pricing.yahoo.histories[instruments.listing_of(a)] = [
        (yesterday, Decimal("4"), "EUR"),
        (today, Decimal("5"), "EUR"),
    ]
    pricing = await fake_pricing_factory(svc)
    assert await prices.fetch_history(db, pricing, a, yesterday) == 1
    stored = (await db.execute(select(Price.day, Price.is_close))).all()
    assert [tuple(row) for row in stored] == [(yesterday, True)]

    fake_pricing.yahoo.as_of = now
    fake_pricing.yahoo.price(instruments.listing_of(a), "6")
    await prices.refresh(db, pricing, household.id)
    got = await prices.price_on(db, a.id, today)
    assert got is not None and (got.price, got.is_close) == (Decimal("6"), False)


async def test_refresh_only_asks_for_the_kinds_it_was_given(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    await _three(db, household)
    coin = await instruments.get_or_create_instrument(
        db,
        household.id,
        listing(
            kind="crypto",
            symbol="EXC",
            exchange="CRYPTO",
            currency="EUR",
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id="examplecoin",
        ),
    )
    await _hold(db, household, coin)
    fake_pricing.coingecko.default_price = Decimal("3")
    pricing = await fake_pricing_factory(svc)
    result = await prices.refresh(db, pricing, household.id, kinds={"crypto"})
    assert result == RefreshResult(refreshed=1, failed=0)
    assert fake_pricing.alpha_vantage.asked == [] and fake_pricing.yahoo.asked == []
    assert (await prices.latest_prices(db, [coin.id]))[coin.id].price == Decimal("3")


async def test_refresh_skips_an_instrument_sold_out_everywhere(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    """Sold out, it would still take a share of Alpha Vantage's 25 a day, four times a day,
    for good (M4)."""
    held, sold, _ = await _three(db, household)
    holding = (
        await db.execute(select(Holding).where(Holding.instrument_id == sold.id))
    ).scalar_one()
    db.add(
        LedgerEntry(
            holding_id=holding.id,
            day=date(2026, 10, 2),
            type="sell",
            units=Decimal(-1),
            source="manual",
        )
    )
    await db.flush()
    fake_pricing.alpha_vantage.default_price = Decimal("10")
    pricing = await fake_pricing_factory(svc)
    result = await prices.refresh(db, pricing, household.id)
    assert result == RefreshResult(refreshed=2, failed=0)
    assert sold.av_symbol not in {item.av_symbol for item in fake_pricing.alpha_vantage.asked}
    assert held.av_symbol in {item.av_symbol for item in fake_pricing.alpha_vantage.asked}


async def test_refresh_skips_an_instrument_nothing_holds_unless_asked_for_it(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    held, _, _ = await _three(db, household)
    orphan = await instruments.get_or_create_instrument(
        db, household.id, listing(symbol="ORP", yahoo_symbol="ORP.DE", av_symbol="ORP.DEX")
    )
    fake_pricing.alpha_vantage.default_price = Decimal("10")
    pricing = await fake_pricing_factory(svc)
    result = await prices.refresh(db, pricing, household.id)
    assert result == RefreshResult(refreshed=3, failed=0)
    assert orphan.av_symbol not in {item.av_symbol for item in fake_pricing.alpha_vantage.asked}
    assert orphan.id not in await prices.latest_prices(db, [held.id, orphan.id])

    result = await prices.refresh(db, pricing, household.id, instrument_ids=[orphan.id])
    assert result == RefreshResult(refreshed=1, failed=0)
    assert (await prices.latest_prices(db, [orphan.id]))[orphan.id].price == Decimal("10")


def test_crypto_goes_stale_after_six_hours_and_etfs_after_four_days() -> None:
    assert prices.STALE_AFTER == {"crypto": timedelta(hours=6), "default": timedelta(days=4)}
    assert not prices.is_stale("crypto", NOW - timedelta(hours=6), NOW)
    assert prices.is_stale("crypto", NOW - timedelta(hours=6, seconds=1), NOW)
    assert not prices.is_stale("etf", NOW - timedelta(days=4), NOW)
    assert prices.is_stale("etf", NOW - timedelta(days=4, seconds=1), NOW)
    assert not prices.is_stale("etf", NOW - timedelta(hours=7), NOW)


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def _committed_instruments(app: FastAPI, household: Household) -> None:
    async with app.state.session_factory() as s:
        await _three(s, household)
        coin = await instruments.get_or_create_instrument(
            s,
            household.id,
            listing(
                kind="crypto",
                symbol="EXC",
                exchange="CRYPTO",
                yahoo_symbol=None,
                av_symbol=None,
                coingecko_id="examplecoin",
            ),
        )
        await _hold(s, household, coin)
        await s.commit()


async def test_refresh_job_never_fails_the_run_when_nothing_could_be_priced(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 12, 10, tzinfo=UTC))
    await _committed_instruments(app, household)  # the fakes know no price
    result = await jobs.refresh_prices(_ctx(app), {})
    assert result["status"] == "ok"
    assert result["refreshed"] == 0
    assert (result["failed"], result["unpriced"]) == (0, 4)


async def test_the_job_prices_crypto_every_hour_and_the_rest_at_market_hours(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _committed_instruments(app, household)
    fake_pricing.coingecko.default_price = Decimal("3")
    fake_pricing.yahoo.default_price = Decimal("9")

    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 13, 10, tzinfo=UTC))
    off_hours = await jobs.refresh_prices(_ctx(app), {})
    assert (off_hours["refreshed"], off_hours["failed"]) == (1, 0)
    assert fake_pricing.yahoo.asked == []

    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 24, 12, 10, tzinfo=UTC))  # Sat
    weekend = await jobs.refresh_prices(_ctx(app), {})
    assert (weekend["refreshed"], weekend["failed"]) == (1, 0)
    assert fake_pricing.yahoo.asked == []

    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 12, 10, tzinfo=UTC))
    market = await jobs.refresh_prices(_ctx(app), {})
    assert (market["refreshed"], market["failed"]) == (4, 0)


async def _quoted_at(app: FastAPI, fetched: datetime) -> None:
    """Every held listing has a quote the hourly run fetched at `fetched`."""
    async with app.state.session_factory() as s:
        for instrument in (await s.execute(select(Instrument))).scalars():
            s.add(
                Price(
                    instrument_id=instrument.id,
                    as_of=fetched,
                    day=fetched.date(),
                    price=Decimal("5"),
                    currency="EUR",
                    provider="yahoo",
                    is_close=False,
                    created_at=fetched,
                    updated_at=fetched,
                )
            )
        await s.commit()


async def test_a_wake_after_a_missed_market_slot_prices_the_stocks_at_once(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The host slept through Friday's 08:10: its 09:15 catch-up prices the stocks, not just
    the coin, and the runs after it wait for 12:10 again."""
    await _committed_instruments(app, household)
    await _quoted_at(app, datetime(2026, 10, 22, 20, 10, 30, tzinfo=UTC))  # Thursday's last
    fake_pricing.coingecko.default_price = Decimal("3")
    fake_pricing.yahoo.default_price = Decimal("9")

    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 9, 15, tzinfo=UTC))
    woke = await jobs.refresh_prices(_ctx(app), {})
    assert woke["refreshed"] == 4
    assert {item.symbol for item in fake_pricing.yahoo.asked} == {"AAA", "BBB", "CCC"}

    fake_pricing.yahoo.asked.clear()
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 10, 10, tzinfo=UTC))
    assert (await jobs.refresh_prices(_ctx(app), {}))["refreshed"] == 1
    assert fake_pricing.yahoo.asked == []


async def test_quotes_from_the_last_market_slot_need_no_catch_up(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await _committed_instruments(app, household)
    fake_pricing.coingecko.default_price = Decimal("3")
    fake_pricing.yahoo.default_price = Decimal("9")
    # Friday's 20:10 ran; Saturday and Sunday have no slot of their own.
    await _quoted_at(app, datetime(2026, 10, 23, 20, 10, 30, tzinfo=UTC))
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 25, 9, 10, tzinfo=UTC))
    assert (await jobs.refresh_prices(_ctx(app), {}))["refreshed"] == 1
    assert fake_pricing.yahoo.asked == []


def test_a_missed_market_slot_makes_the_next_hourly_run_the_next_refresh() -> None:
    woke = datetime(2026, 10, 23, 9, 15, tzinfo=UTC)
    assert jobs.last_refresh_at("stock", woke) == datetime(2026, 10, 23, 8, 10, tzinfo=UTC)
    assert jobs.last_refresh_at("etf", datetime(2026, 10, 26, 7, 0, tzinfo=UTC)) == datetime(
        2026, 10, 23, 20, 10, tzinfo=UTC
    )
    assert jobs.next_refresh_at("stock", woke) == datetime(2026, 10, 23, 12, 10, tzinfo=UTC)
    assert jobs.next_refresh_at("stock", woke, behind=True) == datetime(
        2026, 10, 23, 10, 10, tzinfo=UTC
    )


async def test_rates_the_16_10_run_missed_are_fetched_on_wake(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fetched = datetime(2026, 10, 22, 16, 10, 30, tzinfo=UTC)  # Thursday's daily file
    async with app.state.session_factory() as s:
        s.add(
            FxRate(
                day=date(2026, 10, 22),
                currency="USD",
                per_eur=Decimal("1.1"),
                created_at=fetched,
                updated_at=fetched,
            )
        )
        await s.commit()
    fake_ecb.today = {"USD": Decimal("1.2")}
    # Friday's 16:10 was slept through: the 18:20 catch-up fetches the daily file.
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 18, 20, tzinfo=UTC))
    await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["daily"]
    # Fetched: the next runs wait for Saturday's 16:10.
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 19, 10, tzinfo=UTC))
    await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["daily"]


async def test_a_forced_run_prices_every_kind_at_any_hour_within_the_alpha_vantage_budget(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Refresh prices (Ruling 52): the household's held listings, whatever the hour, through
    the same sources and the same Alpha Vantage budget as the hourly run."""
    await _committed_instruments(app, household)
    fake_pricing.coingecko.default_price = Decimal("3")
    fake_pricing.alpha_vantage.default_price = Decimal("9")
    fake_pricing.today = date(2026, 10, 24)
    async with app.state.session_factory() as s:
        # Today's 25 Alpha Vantage requests are spent.
        await SettingsService(s, app.state.data_keys).set(
            USAGE_KEY, {"day": "2026-10-24", "count": 25}, None
        )
        await s.commit()
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 24, 12, 10, tzinfo=UTC))  # Sat

    forced = await jobs.refresh_prices(
        _ctx(app), {"household_id": str(household.id), "force": True}
    )
    # The stocks were asked for on a Saturday; Yahoo had nothing and Alpha Vantage, its budget
    # spent, was asked nothing: they were never priced, so they count as unpriced, not failed.
    assert (forced["refreshed"], forced["failed"], forced["unpriced"]) == (1, 0, 3)
    assert {item.symbol for item in fake_pricing.yahoo.asked} == {"AAA", "BBB", "CCC"}
    assert fake_pricing.alpha_vantage.asked == []

    fake_pricing.yahoo.default_price = Decimal("9")
    again = await jobs.refresh_prices(_ctx(app), {"household_id": str(household.id), "force": True})
    assert (again["refreshed"], again["failed"]) == (4, 0)


async def test_a_forced_run_for_an_id_that_is_not_one_fails(
    app: FastAPI, household: Household, fake_pricing: FakePricing, fake_ecb: FakeEcb
) -> None:
    with pytest.raises(ValueError, match="household_id"):
        await jobs.refresh_prices(_ctx(app), {"household_id": "not-an-id", "force": True})


async def test_the_job_backfills_fx_once_then_refreshes_it_daily_at_16(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_ecb.days = {date(2026, 10, 22): {"USD": Decimal("1.1")}}
    fake_ecb.today = {"USD": Decimal("1.2")}
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 13, 10, tzinfo=UTC))
    await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["history"]
    await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["history"]  # not empty any more, and not 16:10

    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 16, 10, tzinfo=UTC))
    await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["history", "daily"]
    async with app.state.session_factory() as s:
        n = (await s.execute(select(func.count()).select_from(FxRate))).scalar_one()
    assert n == 2


async def test_the_job_commits_the_alpha_vantage_budget_before_its_requests(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The reservation is visible to another session while the requests are still running."""
    await _committed_instruments(app, household)
    seen: list[Any] = []

    async def latest(listings: list[Any]) -> dict[Any, Any]:
        async with app.state.session_factory() as other:
            seen.append(await SettingsService(other, app.state.data_keys).get(USAGE_KEY))
        return {}

    monkeypatch.setattr(fake_pricing.alpha_vantage, "latest", latest)
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 12, 10, tzinfo=UTC))
    await jobs.refresh_prices(_ctx(app), {})
    assert seen and all(s == {"day": "2026-10-23", "count": 3} for s in seen)


async def test_rates_ten_days_old_are_caught_up_at_any_hour_and_the_gap_recomputed(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with app.state.session_factory() as s:
        s.add(FxRate(day=date(2026, 10, 13), currency="USD", per_eur=Decimal("1.1")))
        await s.commit()
    fake_ecb.days = {date(2026, 10, 22): {"USD": Decimal("1.2")}}
    # 13:10 on a Friday: not the daily file's hour.
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 13, 10, tzinfo=UTC))
    result = await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["recent"]
    assert result["fx_rows"] == 1 and "fx_failed" not in result
    async with app.state.session_factory() as s:
        runs = (
            await s.execute(select(JobRun.payload).where(JobRun.job_name == "investments.snapshot"))
        ).scalars()
        assert list(runs) == [{"from": "2026-10-14"}]
    # Caught up: the next run asks nothing until 16:10.
    await jobs.refresh_prices(_ctx(app), {})
    assert fake_ecb.calls == ["recent"]


async def test_an_ecb_that_does_not_answer_is_logged_with_its_cause_and_flagged(
    app: FastAPI,
    household: Household,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def down() -> dict[date, dict[str, Decimal]]:
        raise fx.FxUnavailable("The ECB answered 502")

    fake_ecb.history = down  # type: ignore[method-assign]
    caplog.set_level(logging.WARNING, logger="finpanel.investments")
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 13, 10, tzinfo=UTC))
    result = await jobs.refresh_prices(_ctx(app), {})
    assert result["status"] == "ok"
    assert (result["fx_rows"], result["fx_failed"]) == (0, True)
    assert "The ECB answered 502" in [getattr(r, "cause", None) for r in caplog.records]


async def test_a_coin_priced_below_the_tables_precision_leaves_the_others_priced(
    app: FastAPI, household: Household, fake_ecb: FakeEcb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A price that rounds to nothing in Numeric(28, 10) would break the one INSERT the whole
    refresh is written in: it is dropped as no price, and the rest is stored."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v3/simple/price"
        return httpx.Response(
            200,
            content=b'{"tinycoin": {"usd": 0.00000000004, "last_updated_at": 1761200000},'
            b' "goodcoin": {"usd": 3.5, "last_updated_at": 1761200000}}',
        )

    fake = FakePricing()

    async def factory(settings: SettingsService) -> Pricing:
        return Pricing(
            yahoo=fake.yahoo,
            coingecko=CoinGeckoSource(
                None, client=httpx.AsyncClient(transport=httpx.MockTransport(handler))
            ),
            alpha_vantage=None,
            settings=settings,
            today=lambda: fake.today,
        )

    monkeypatch.setattr(pricing_service, "FACTORY", factory)
    async with app.state.session_factory() as s:
        coins = [
            await instruments.get_or_create_instrument(
                s,
                household.id,
                listing(
                    kind="crypto",
                    symbol=symbol,
                    exchange="CoinGecko",
                    currency="USD",
                    yahoo_symbol=None,
                    av_symbol=None,
                    coingecko_id=cid,
                ),
            )
            for symbol, cid in (("TNY", "tinycoin"), ("GDC", "goodcoin"))
        ]
        await _hold(s, household, *coins)
        await s.commit()
    monkeypatch.setattr(jobs, "_now", lambda: datetime(2026, 10, 23, 13, 10, tzinfo=UTC))
    result = await jobs.refresh_prices(_ctx(app), {})
    assert (result["status"], result["refreshed"], result["failed"], result["unpriced"]) == (
        "ok",
        1,
        0,
        1,
    )
    async with app.state.session_factory() as s:
        stored = (await s.execute(select(Price.instrument_id, Price.price))).all()
    assert [tuple(row) for row in stored] == [(coins[1].id, Decimal("3.5"))]


async def test_a_history_close_below_the_tables_precision_is_skipped(
    household: Household, db: AsyncSession, svc: SettingsService, fake_pricing: FakePricing
) -> None:
    (a,) = (await _three(db, household))[:1]
    fake_pricing.yahoo.histories[instruments.listing_of(a)] = [
        (date(2026, 10, 20), Decimal("4E-11"), "EUR"),
        (date(2026, 10, 21), Decimal("5"), "EUR"),
    ]
    pricing = await fake_pricing_factory(svc)
    assert await prices.fetch_history(db, pricing, a, date(2026, 10, 20)) == 1
    days = (await db.execute(select(Price.day))).scalars().all()
    assert days == [date(2026, 10, 21)]
