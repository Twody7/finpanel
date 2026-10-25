"""The investments API: the overview, search, adding an instrument, recording, listing,
deleting and restoring entries, and choosing another market.

The app's own sessions serve these routes, so what a test sets up is committed (`_committed`)
and the household fixture's TRUNCATE clears it. Dates sit around a fixed today and now
(`valuation.today` and `service.now` are patched); every figure is invented.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, time
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import fx, instruments, ledger, service, valuation
from finpanel.modules.investments.models import (
    FxRate,
    Holding,
    Instrument,
    LedgerEntry,
    Price,
    ValuationSnapshot,
)
from finpanel.modules.investments.pricing.provider import Listing, PriceUnavailable
from finpanel.modules.investments.schemas import EntryIn
from finpanel.modules.jobs.models import JobRun
from tests.modules.investments.conftest import FakeEcb, FakePricing
from tests.modules.investments.conftest import listing as make_listing

TODAY = date(2026, 10, 23)
NOW = datetime(2026, 10, 23, 16, 0, tzinfo=UTC)
ACTOR = uuid.uuid4()
BASE = "/api/v1/investments"


@pytest.fixture(autouse=True)
def _clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: TODAY)
    monkeypatch.setattr(service, "now", lambda: NOW)


@asynccontextmanager
async def _committed(app: FastAPI) -> AsyncIterator[AsyncSession]:
    async with app.state.session_factory() as s:
        yield s
        await s.commit()


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


# Builders


async def _manual(
    s: AsyncSession,
    household: Household,
    name: str,
    *,
    manual_kind: str = "broker_cash",
    amount: str = "1000.0000",
    owner: uuid.UUID | None = None,
) -> Account:
    account = await banking.create_manual_account(
        s,
        household_id=household.id,
        actor_id=ACTOR,
        display_name=name,
        manual_kind=manual_kind,
        currency="EUR",
        amount=Decimal(amount),
    )
    account.owner_child_id = owner
    await s.flush()
    return account


async def _instrument(
    s: AsyncSession, household: Household, symbol: str, *, kind: str = "etf", currency: str = "EUR"
) -> Instrument:
    instrument = Instrument(
        household_id=household.id,
        kind=kind,
        name=f"Example {symbol}",
        symbol=symbol,
        exchange="CRYPTO" if kind == "crypto" else "AMS",
        currency=currency,
        yahoo_symbol=None if kind == "crypto" else f"{symbol}.AS",
        coingecko_id=f"coin-{symbol.lower()}" if kind == "crypto" else None,
    )
    s.add(instrument)
    await s.flush()
    return instrument


async def _entry(
    s: AsyncSession,
    account: Account,
    instrument: Instrument,
    units: str,
    day: date,
    *,
    price: str | None = None,
    fees: str | None = None,
    owner: uuid.UUID | None = None,
) -> LedgerEntry:
    """An entry written straight to the ledger: no cash moves and nothing is queued."""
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
    row = LedgerEntry(
        holding_id=holding.id,
        owner_child_id=owner,
        day=day,
        type="buy" if Decimal(units) > 0 else "sell",
        units=Decimal(units),
        price=None if price is None else Decimal(price),
        fees=None if fees is None else Decimal(fees),
        source="manual",
    )
    s.add(row)
    await s.flush()
    return row


async def _price(
    s: AsyncSession, instrument: Instrument, at: datetime, price: str, *, close: bool = False
) -> None:
    s.add(
        Price(
            instrument_id=instrument.id,
            as_of=at,
            day=at.date(),
            price=Decimal(price),
            currency=instrument.currency,
            provider="history" if close else "yahoo",
            is_close=close,
        )
    )
    await s.flush()


async def _snapshot(
    s: AsyncSession, household: Household, day: date, value: str, added: str = "0"
) -> None:
    s.add(
        ValuationSnapshot(
            household_id=household.id,
            day=day,
            value=Decimal(value),
            currency="EUR",
            added=Decimal(added),
            by_kind={},
            missing=0,
        )
    )
    await s.flush()


async def _queued(app: FastAPI) -> list[dict[str, Any]]:
    async with app.state.session_factory() as s:
        rows = await s.execute(
            select(JobRun.payload)
            .where(JobRun.job_name == valuation.JOB_NAME, JobRun.status == "queued")
            .order_by(JobRun.created_at)
        )
        return [dict(p) for p in rows.scalars()]


def _at(day: date, hour: int) -> datetime:
    return datetime.combine(day, time(hour), UTC)


# Fixtures


@dataclass
class Seeded:
    broker: Account
    wallet: Account
    etf: Instrument
    stock: Instrument
    coin: Instrument
    unpriced: Instrument


@pytest.fixture
async def seeded(app: FastAPI, household: Household) -> Seeded:
    """Two accounts: an ETF and a dollar stock at the broker, a coin in both, and an ETF that
    was never priced. The stock's price is a week old."""
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        wallet = await _manual(s, household, "Test wallet", manual_kind="other", amount="0")
        etf = await _instrument(s, household, "EXW")
        stock = await _instrument(s, household, "STK", kind="stock", currency="USD")
        coin = await _instrument(s, household, "CNX", kind="crypto")
        unpriced = await _instrument(s, household, "NOP")
        await _entry(s, broker, etf, "2", date(2026, 9, 1), price="100", fees="1")
        await _entry(s, broker, stock, "4", date(2026, 9, 2), price="40")
        await _entry(s, broker, coin, "0.01", date(2026, 9, 3))
        await _entry(s, wallet, coin, "0.02", date(2026, 9, 4), price="30000")
        await _entry(s, broker, unpriced, "3", date(2026, 9, 5))
        await _price(s, etf, _at(date(2026, 9, 30), 20), "100", close=True)
        await _price(s, etf, _at(date(2026, 10, 22), 20), "110")
        await _price(s, stock, _at(date(2026, 10, 15), 20), "50")
        await _price(s, coin, datetime(2026, 9, 30, 23, 59, 59, tzinfo=UTC), "30000", close=True)
        await _price(s, coin, datetime(2026, 10, 22, 23, 59, 59, tzinfo=UTC), "39000", close=True)
        await _price(s, coin, _at(TODAY, 15), "40000")
        # A dollar was a euro when the stock was bought, and is 0.80 euro now.
        s.add(FxRate(day=date(2026, 9, 1), currency="USD", per_eur=Decimal("1")))
        s.add(FxRate(day=date(2026, 10, 20), currency="USD", per_eur=Decimal("1.25")))
        await _snapshot(s, household, date(2026, 9, 30), "1000.0000")
        await _snapshot(s, household, date(2026, 10, 10), "1100.0000", added="50.0000")
    return Seeded(broker, wallet, etf, stock, coin, unpriced)


@dataclass
class WithChild(Seeded):
    child: uuid.UUID
    childs_account: Account


@pytest.fixture
async def seeded_with_child(app: FastAPI, household: Household, seeded: Seeded) -> WithChild:
    """The seeded household, plus a child who owns an account of their own (with ETF units and
    cash) and one ETF unit inside the household's broker account."""
    async with _committed(app) as s:
        child = HouseholdChild(household_id=household.id, name="Kiddo")
        s.add(child)
        await s.flush()
        childs = await _manual(s, household, "Kiddo savings", amount="75.5000", owner=child.id)
        etf = await s.get(Instrument, seeded.etf.id)
        broker = await s.get(Account, seeded.broker.id)
        assert etf is not None and broker is not None
        await _entry(s, childs, etf, "5", date(2026, 9, 6), price="100")
        await _entry(s, broker, etf, "1", date(2026, 9, 7), price="100", owner=child.id)
        child_id = child.id
    return WithChild(**vars(seeded), child=child_id, childs_account=childs)


@pytest.fixture
async def broker(app: FastAPI, household: Household) -> Account:
    async with _committed(app) as s:
        return await _manual(s, household, "Test broker")


@pytest.fixture
async def listing(app: FastAPI, household: Household) -> Instrument:
    async with _committed(app) as s:
        return await instruments.get_or_create_instrument(s, household.id, make_listing())


@pytest.fixture
def other_listing() -> Listing:
    """The same invented fund on another market."""
    return make_listing(
        name="Example ETF (Amsterdam)",
        symbol="ABCA",
        exchange="AMS",
        yahoo_symbol="ABCA.AS",
        av_symbol=None,
    )


@pytest.fixture
def pricing(fake_pricing: FakePricing) -> FakePricing:
    """Yahoo only (no Alpha Vantage key), pricing anything it is asked about at 12.5."""
    fake_pricing.alpha_vantage_key = False
    fake_pricing.yahoo.default_price = Decimal("12.5")
    return fake_pricing


def _listing_body(item: Listing) -> dict[str, Any]:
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


def _line(body: dict[str, Any], symbol: str) -> dict[str, Any]:
    (found,) = [
        line
        for group in body["groups"]
        for line in group["lines"]
        if line["instrument"]["symbol"] == symbol
    ]
    return found


# The overview


async def test_overview_groups_by_kind_and_lists_accounts_under_each_line(
    logged_in: httpx.AsyncClient, seeded: Seeded
) -> None:
    r = await logged_in.get(f"{BASE}/overview")
    assert r.status_code == 200, r.text
    body = r.json()

    # Holdings only: 2 x 110 + 4 x 50 USD at 0.80 + 0.03 x 40000. The never-priced ETF is left
    # out and counted; the week-old stock price still counts and is flagged.
    assert body["currency"] == "EUR"
    assert body["worth"] == "1580.0000"
    assert body["unpriced"] == 1 and body["stale"] == 1
    assert body["prices_as_of"] == "2026-10-23T15:00:00Z"
    assert body["last_30_days"] == {
        "base_day": "2026-09-30",
        # Like with like (Ruling 42): the ETF and the coin, 2 x 100 + 0.03 x 30,000 then and
        # 2 x 110 + 0.03 x 40,000 now. The stock (first priced 15 October) had no price on
        # 30 September: left out, and counted. The never-priced ETF is left out too, but
        # `unpriced` names it: it isn't counted twice.
        "change": "320.0000",
        "pct": "29.09",
        "added": "0.0000",
        "left_out": 1,
    }
    assert body["since_year"]["base_day"] == "2026-09-30"
    # No paid vs worth, and no broker cash: that is a balance, on the Accounts tab.
    assert "paid_vs_worth" not in body and "broker_cash" not in body
    assert body["split"] == [
        {"kind": "etf", "value": "220.0000", "pct": "13.92"},
        {"kind": "stock", "value": "160.0000", "pct": "10.13"},
        {"kind": "crypto", "value": "1200.0000", "pct": "75.95"},
    ]

    assert [(g["kind"], g["value"]) for g in body["groups"]] == [
        ("etf", "220.0000"),
        ("stock", "160.0000"),
        ("crypto", "1200.0000"),
    ]
    etfs = body["groups"][0]["lines"]
    # By value, the unpriced one last.
    assert [line["instrument"]["symbol"] for line in etfs] == ["EXW", "NOP"]
    assert etfs[1]["price"] is None and etfs[1]["value"] is None

    exw = _line(body, "EXW")
    assert exw["instrument"] == {
        "id": str(seeded.etf.id),
        "kind": "etf",
        "name": "Example EXW",
        "symbol": "EXW",
        "exchange": "AMS",
        "exchange_name": "Amsterdam",
        "currency": "EUR",
        "isin": None,
        "coingecko_id": None,
        "has_logo": False,
    }
    assert exw["units"] == "2.0000000000"
    assert exw["price"] == {
        "amount": "110.0000000000",
        "currency": "EUR",
        "as_of": "2026-10-22T20:00:00Z",
        "day": "2026-10-22",
        "is_close": False,
        "stale": False,
        # The ETF's price before 22 October is from 30 September: no day move.
        "day_change_pct": None,
        "base_amount": "110.0000000000",
    }
    # A close says it is one, and the day it closed.
    coin = _line(body, "CNX")
    assert (coin["price"]["day"], coin["price"]["is_close"]) == ("2026-10-23", False)
    assert exw["value"] == "220.0000"
    assert "paid_vs_worth" not in exw
    assert exw["can_buy_more"] is True

    stk = _line(body, "STK")
    assert stk["price"]["stale"] is True and stk["price"]["currency"] == "USD"
    assert stk["value"] == "160.0000"

    coin = _line(body, "CNX")
    assert coin["units"] == "0.0300000000"
    assert coin["value"] == "1200.0000"
    assert coin["accounts"] == [
        {
            "account_id": str(seeded.broker.id),
            "display_name": "Test broker",
            "units": "0.0100000000",
            "by_hand": True,
        },
        {
            "account_id": str(seeded.wallet.id),
            "display_name": "Test wallet",
            "units": "0.0200000000",
            "by_hand": True,
        },
    ]

    # What each account holds, for the Accounts tab's "Holds".
    assert sorted((a["account_id"], a["value"]) for a in body["accounts"]) == sorted(
        [(str(seeded.broker.id), "780.0000"), (str(seeded.wallet.id), "800.0000")]
    )
    assert body["owned_accounts"] == [] and body["exchanges"] == []


async def test_a_sold_out_line_stays_listed_for_a_month_so_its_history_can_be_corrected(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    seeded: Seeded,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A sale that empties a holding keeps its line (units 0, worth 0, "sold out") until 30
    days after its last entry: History, and with it Delete, stays in reach (I4)."""
    async with _committed(app) as s:
        broker = await s.get(Account, seeded.broker.id)
        etf = await s.get(Instrument, seeded.etf.id)
        assert broker is not None and etf is not None
        await _entry(s, broker, etf, "-2", date(2026, 10, 20), price="110")
        # The close the day before its latest price: a held line would show a day move.
        await _price(s, etf, _at(date(2026, 10, 21), 20), "105", close=True)
    body = (await logged_in.get(f"{BASE}/overview")).json()
    etfs = body["groups"][0]["lines"]
    # Last in its group, after the never-priced line.
    assert [line["instrument"]["symbol"] for line in etfs] == ["NOP", "EXW"]
    exw = etfs[1]
    assert exw["sold_out"] is True
    assert (exw["units"], exw["value"]) == ("0.0000000000", "0.0000")
    assert exw["can_buy_more"] is False and exw["next_price_at"] is None
    # A line held no more has no day move: its price rows are never read for one.
    assert exw["price"]["day_change_pct"] is None
    assert [(a["display_name"], a["units"], a["by_hand"]) for a in exw["accounts"]] == [
        ("Test broker", "0.0000000000", True)
    ]
    # In no figure: worth and the unpriced and stale counts are the held lines' alone.
    assert body["worth"] == "1360.0000"
    assert (body["unpriced"], body["stale"]) == (1, 1)
    assert all(line["sold_out"] is False for g in body["groups"][1:] for line in g["lines"])
    assert all(a["value"] != "0.0000" for a in body["accounts"])

    # 30 days after the sale it is still there; the day after, it is gone.
    for day, listed in ((date(2026, 11, 19), True), (date(2026, 11, 20), False)):
        monkeypatch.setattr(valuation, "today", lambda day=day: day)
        body = (await logged_in.get(f"{BASE}/overview")).json()
        symbols = {line["instrument"]["symbol"] for g in body["groups"] for line in g["lines"]}
        assert ("EXW" in symbols) is listed


async def test_a_price_carries_its_day_move_and_its_amount_in_the_base_currency(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, seeded: Seeded
) -> None:
    """The day move (Ruling 45) compares the latest price with the last one stored for a day
    before it; the base amount (Ruling 50) is the price at the latest rate."""
    async with _committed(app) as s:
        broker = await s.get(Account, seeded.broker.id)
        stock = await s.get(Instrument, seeded.stock.id)
        assert broker is not None and stock is not None
        # The stock fell from 52 to 50 dollars between the 14th and the 15th.
        await _price(s, stock, _at(date(2026, 10, 14), 20), "52", close=True)
        # A franc listing: priced, but the ECB rates hold no franc.
        franc = await _instrument(s, household, "CHX", currency="CHF")
        await _entry(s, broker, franc, "1", date(2026, 9, 8))
        await _price(s, franc, _at(date(2026, 10, 22), 20), "12")
        # A listing priced twice: Friday's close, then Monday's quote (a weekend between).
        weekly = await _instrument(s, household, "WKD")
        await _entry(s, broker, weekly, "1", date(2026, 9, 9))
        await _price(s, weekly, _at(date(2026, 10, 16), 20), "80", close=True)
        await _price(s, weekly, _at(date(2026, 10, 19), 20), "81")
    body = (await logged_in.get(f"{BASE}/overview")).json()

    coin = _line(body, "CNX")["price"]
    # Today's 40,000 against yesterday's close of 39,000.
    assert (coin["day_change_pct"], coin["base_amount"]) == ("2.56", "40000.0000000000")
    stk = _line(body, "STK")["price"]
    # 50 against 52; 50 dollars at 0.80 euro.
    assert (stk["day_change_pct"], stk["base_amount"]) == ("-3.85", "40.0000000000")
    # Monday's quote against Friday's close.
    assert _line(body, "WKD")["price"]["day_change_pct"] == "1.25"
    # No rate: no base amount (and no value).
    chx = _line(body, "CHX")
    assert chx["price"]["base_amount"] is None and chx["value"] is None
    assert chx["price"]["day_change_pct"] is None
    # A price older than a week before the latest is no day's move: none.
    assert _line(body, "EXW")["price"]["day_change_pct"] is None


async def test_a_listing_priced_once_has_no_day_move(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, broker: Account
) -> None:
    async with _committed(app) as s:
        account = await s.get(Account, broker.id)
        assert account is not None
        once = await _instrument(s, household, "ONE")
        await _entry(s, account, once, "1", date(2026, 10, 1))
        await _price(s, once, _at(date(2026, 10, 22), 20), "10")
    price = _line((await logged_in.get(f"{BASE}/overview")).json(), "ONE")["price"]
    assert (price["day_change_pct"], price["base_amount"]) == (None, "10.0000000000")


async def test_overview_leaves_children_out_entirely(
    logged_in: httpx.AsyncClient, seeded_with_child: WithChild
) -> None:
    family = seeded_with_child
    r = await logged_in.get(f"{BASE}/overview")
    assert r.status_code == 200, r.text
    body = r.json()
    # No line, unit, value or account of the child's in the household overview.
    assert body["worth"] == "1580.0000"
    exw = _line(body, "EXW")
    assert exw["units"] == "2.0000000000" and exw["value"] == "220.0000"
    assert [a["units"] for a in exw["accounts"]] == ["2.0000000000"]
    assert str(family.childs_account.id) not in r.text
    assert str(family.child) not in r.text
    assert "Kiddo" not in r.text

    # The child's own overview has them: their account's 5 and their 1 at the broker.
    r = await logged_in.get(f"{BASE}/overview", params={"owner": str(family.child)})
    assert r.status_code == 200, r.text
    child = r.json()
    assert child["worth"] == "660.0000"
    assert [line["instrument"]["symbol"] for g in child["groups"] for line in g["lines"]] == ["EXW"]
    assert _line(child, "EXW")["units"] == "6.0000000000"
    assert "broker_cash" not in child
    assert child["owned_accounts"] == [
        {
            "account_id": str(family.childs_account.id),
            "display_name": "Kiddo savings",
            "cash": {"amount": "75.5000", "currency": "EUR"},
            "holdings_value": "550.0000",
        }
    ]


async def test_an_unknown_owner_is_not_found(logged_in: httpx.AsyncClient, seeded: Seeded) -> None:
    r = await logged_in.get(f"{BASE}/overview", params={"owner": str(uuid.uuid4())})
    assert r.status_code == 404


async def test_an_empty_household_has_nothing_to_show(
    logged_in: httpx.AsyncClient, household: Household
) -> None:
    r = await logged_in.get(f"{BASE}/overview")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["worth"] == "0.0000"
    assert body["groups"] == [] and body["split"] == []
    assert body["last_30_days"] is None
    assert body["prices_as_of"] is None


# Value over time


async def test_value_history_has_the_cards_shape_and_the_kpi_cells_change(
    logged_in: httpx.AsyncClient, seeded: Seeded
) -> None:
    overview = (await logged_in.get(f"{BASE}/overview")).json()
    r = await logged_in.get(f"{BASE}/value-history", params={"range": "last_30_days"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"currency", "range", "nominal_start", "step", "points", "change"}
    assert (body["currency"], body["range"], body["step"]) == ("EUR", "last_30_days", "day")
    assert body["nominal_start"] == "2026-09-23"
    # The stored snapshots from the KPI's base on, then today at the live quotes: the
    # overview's worth.
    assert [p["day"] for p in body["points"]] == ["2026-09-30", "2026-10-10", "2026-10-23"]
    assert body["points"][0] == {"day": "2026-09-30", "value": "1000.0000", "put_in": "0.0000"}
    assert body["points"][-1]["value"] == overview["worth"]
    assert body["change"] == overview["last_30_days"]
    assert body["points"][-1]["put_in"] == body["change"]["added"]

    year = (await logged_in.get(f"{BASE}/value-history", params={"range": "since_year"})).json()
    assert year["nominal_start"] == "2025-12-31"
    assert year["change"] == overview["since_year"]

    every = (await logged_in.get(f"{BASE}/value-history", params={"range": "all"})).json()
    assert every["nominal_start"] == every["points"][0]["day"] == "2026-09-30"


async def test_a_childs_value_history_is_scoped_like_their_overview(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, seeded_with_child: WithChild
) -> None:
    family = seeded_with_child
    async with _committed(app) as s:
        await valuation.write_snapshots(s, household.id, date(2026, 9, 23), date(2026, 10, 22))
    for owner in (None, str(family.child)):
        params = {} if owner is None else {"owner": owner}
        overview = (await logged_in.get(f"{BASE}/overview", params=params)).json()
        for range_ in ("last_30_days", "since_year"):
            r = await logged_in.get(f"{BASE}/value-history", params={**params, "range": range_})
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["change"] == overview[range_], (owner, range_)
            assert body["points"][-1]["value"] == overview["worth"], (owner, range_)
    child = (
        await logged_in.get(
            f"{BASE}/value-history", params={"owner": str(family.child), "range": "last_30_days"}
        )
    ).json()
    # Their 6 ETF units, never the household's lines.
    assert child["points"][-1]["value"] == "660.0000"


async def test_value_history_refuses_an_unknown_owner_or_range(
    logged_in: httpx.AsyncClient, seeded: Seeded
) -> None:
    r = await logged_in.get(
        f"{BASE}/value-history", params={"owner": str(uuid.uuid4()), "range": "all"}
    )
    assert r.status_code == 404
    r = await logged_in.get(f"{BASE}/value-history", params={"range": "year"})
    assert r.status_code == 422
    r = await logged_in.get(f"{BASE}/value-history")
    assert r.status_code == 422


async def test_an_empty_household_has_no_value_history(
    logged_in: httpx.AsyncClient, household: Household
) -> None:
    r = await logged_in.get(f"{BASE}/value-history", params={"range": "all"})
    assert r.status_code == 200, r.text
    assert (r.json()["points"], r.json()["change"]) == ([], None)


# Recording


async def test_record_a_buy_returns_the_cash_move(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    payload = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "2",
        "price": "131.80",
        "fees": "1.00",
    }
    r = await logged_in.post(f"{BASE}/entries", json=payload, headers=await _csrf(logged_in))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["cash"] == {
        "account_id": str(broker.id),
        "before": "1000.0000",
        "after": "735.4000",
    }
    (entry,) = body["entries"]
    assert entry["type"] == "buy" and entry["units"] == "2.0000000000"
    assert entry["price"] == "131.8000000000" and entry["fees"] == "1.0000"
    assert entry["cash_amount"] == "-264.6000" and entry["cash_currency"] == "EUR"
    assert entry["account_id"] == str(broker.id) and entry["account_name"] == "Test broker"
    assert entry["instrument_id"] == str(listing.id) and entry["day"] == "2026-10-21"

    r = await logged_in.get(f"{BASE}/instruments/{listing.id}/entries")
    assert r.status_code == 200
    assert [e["id"] for e in r.json()] == [entry["id"]]


async def test_the_households_first_entry_queues_the_backfill_once(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    h = await _csrf(logged_in)
    first = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": TODAY.isoformat(),
        "units": "1",
    }
    r = await logged_in.post(f"{BASE}/entries", json=first, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["cash"] is None
    assert await _queued(app) == [{"backfill": True}]

    r = await logged_in.post(f"{BASE}/entries", json=first, headers=h)
    assert r.status_code == 200
    assert await _queued(app) == [{"backfill": True}]


async def test_a_refused_entry_answers_with_the_reason(
    logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    sale = {
        "type": "sell",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "1",
    }
    r = await logged_in.post(f"{BASE}/entries", json=sale, headers=await _csrf(logged_in))
    assert r.status_code == 409
    assert r.json()["detail"] == "You hold 0 there"


async def test_an_entry_after_tomorrow_is_refused_and_tomorrow_taken(
    logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    h = await _csrf(logged_in)
    buy = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "units": "1",
    }
    r = await logged_in.post(f"{BASE}/entries", json={**buy, "day": "2026-10-25"}, headers=h)
    assert r.status_code == 422
    assert r.json()["detail"] == "The date is in the future: pick today or an earlier day"
    # Tomorrow in UTC is today ahead of UTC: finpanel keeps no household time zone.
    r = await logged_in.post(f"{BASE}/entries", json={**buy, "day": "2026-10-24"}, headers=h)
    assert r.status_code == 200, r.text


async def test_an_archived_accounts_entries_cannot_be_deleted(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    h = await _csrf(logged_in)
    buy = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "2",
        "price": "10",
    }
    entry = (await logged_in.post(f"{BASE}/entries", json=buy, headers=h)).json()["entries"][0]
    assert (
        await logged_in.post(f"/api/v1/accounts/{broker.id}/archive", headers=h)
    ).status_code < 300

    r = await logged_in.delete(f"{BASE}/entries/{entry['id']}", headers=h)
    assert r.status_code == 409
    assert r.json()["detail"] == "The account is archived: restore it to record entries"
    r = await logged_in.post(f"{BASE}/entries", json=buy, headers=h)
    assert r.status_code == 409
    entries = (await logged_in.get(f"{BASE}/instruments/{listing.id}/entries")).json()
    assert [e["id"] for e in entries] == [entry["id"]]


async def test_delete_then_restore_an_entry(
    logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    h = await _csrf(logged_in)
    buy = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "2",
        "price": "10",
    }
    entry = (await logged_in.post(f"{BASE}/entries", json=buy, headers=h)).json()["entries"][0]

    r = await logged_in.delete(f"{BASE}/entries/{entry['id']}", headers=h)
    assert r.status_code == 200, r.text
    deleted = r.json()
    assert deleted["id"] == entry["id"] and deleted["units"] == "2.0000000000"
    assert deleted["cash_amount"] == "-20.0000"
    assert (await logged_in.get(f"{BASE}/instruments/{listing.id}/entries")).json() == []

    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["id"] == entry["id"] and r.json()["cash_amount"] == "-20.0000"
    entries = (await logged_in.get(f"{BASE}/instruments/{listing.id}/entries")).json()
    assert [e["id"] for e in entries] == [entry["id"]]

    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, headers=h)
    assert r.status_code == 409


@pytest.mark.parametrize(
    ("over", "message"),
    [
        ({"cash_amount": "20.0000"}, "A buy's cash goes out: its amount is below zero"),
        (
            {"type": "sell", "units": "-2.0000000000", "cash_amount": "-20.0000"},
            "A sale's cash is its proceeds less its fees: its sign doesn't match them",
        ),
        (
            {"type": "adjust", "price": None, "fees": None},
            "An adjustment or an opening moves no cash",
        ),
        (
            {"type": "opening", "price": None, "fees": None},
            "An adjustment or an opening moves no cash",
        ),
    ],
)
async def test_an_undo_whose_cash_contradicts_its_type_is_refused(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    broker: Account,
    listing: Instrument,
    over: dict[str, Any],
    message: str,
) -> None:
    h = await _csrf(logged_in)
    buy = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "2",
        "price": "10",
    }
    entry = (await logged_in.post(f"{BASE}/entries", json=buy, headers=h)).json()["entries"][0]
    deleted = (await logged_in.delete(f"{BASE}/entries/{entry['id']}", headers=h)).json()
    r = await logged_in.post(f"{BASE}/entries/restore", json={**deleted, **over}, headers=h)
    assert r.status_code == 422, r.text
    assert message in r.text
    async with _committed(app) as s:
        assert await s.get(LedgerEntry, uuid.UUID(entry["id"])) is None
        assert await banking.manual_balance(s, broker.id) == Decimal("1000.0000")


async def test_a_sale_whose_fees_outweigh_its_proceeds_can_be_deleted_and_put_back(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    h = await _csrf(logged_in)
    base = {"instrument_id": str(listing.id), "account_id": str(broker.id), "day": "2026-10-21"}
    r = await logged_in.post(
        f"{BASE}/entries", json={**base, "type": "buy", "units": "2", "price": "10"}, headers=h
    )
    assert r.status_code == 200, r.text
    # 1 unit at 1, with 5 of fees: the sale costs 4 of cash.
    r = await logged_in.post(
        f"{BASE}/entries",
        json={**base, "type": "sell", "units": "1", "price": "1", "fees": "5"},
        headers=h,
    )
    assert r.status_code == 200, r.text
    sale = r.json()["entries"][0]
    assert sale["cash_amount"] == "-4.0000"

    r = await logged_in.delete(f"{BASE}/entries/{sale['id']}", headers=h)
    assert r.status_code == 200, r.text
    deleted = r.json()
    assert deleted["cash_amount"] == "-4.0000"
    async with _committed(app) as s:
        assert await banking.manual_balance(s, broker.id) == Decimal("980.0000")

    # A forged undo whose cash says the sale brought money in is refused.
    r = await logged_in.post(
        f"{BASE}/entries/restore", json={**deleted, "cash_amount": "4.0000"}, headers=h
    )
    assert r.status_code == 422, r.text
    assert "A sale's cash is its proceeds less its fees" in r.text

    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["cash_amount"] == "-4.0000"
    async with _committed(app) as s:
        assert await banking.manual_balance(s, broker.id) == Decimal("976.0000")


async def test_an_entry_its_undo_would_refuse_is_not_deleted_rather_than_a_500(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    async with _committed(app) as s:
        await _entry(s, broker, listing, "3", date(2026, 10, 1), price="10")
        # Written some other way than the ledger: a sale whose cash contradicts its fees.
        row = await _entry(s, broker, listing, "-1", date(2026, 10, 2), price="1", fees="5")
        row.cash_amount, row.cash_currency = Decimal("4"), "EUR"
        row_id = row.id
    r = await logged_in.delete(f"{BASE}/entries/{row_id}", headers=await _csrf(logged_in))
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "This entry holds values its undo couldn't put back, so it isn't deleted",
    )
    async with _committed(app) as s:
        assert await s.get(LedgerEntry, row_id) is not None


async def test_entries_of_another_households_instrument_are_not_found(
    logged_in: httpx.AsyncClient, household: Household
) -> None:
    r = await logged_in.get(f"{BASE}/instruments/{uuid.uuid4()}/entries")
    assert r.status_code == 404
    r = await logged_in.delete(f"{BASE}/entries/{uuid.uuid4()}", headers=await _csrf(logged_in))
    assert r.status_code == 404


# Search and instruments


async def test_search_is_refused_under_two_characters(logged_in: httpx.AsyncClient) -> None:
    for q in ("", "a", " b "):
        r = await logged_in.get(f"{BASE}/search", params={"q": q})
        assert r.status_code == 422, (q, r.status_code)


async def test_search_returns_listings(
    logged_in: httpx.AsyncClient, household: Household, pricing: FakePricing
) -> None:
    pricing.yahoo.results = [make_listing(isin="IE00EXAMPLE1")]
    pricing.coingecko.results = [
        make_listing(
            kind="crypto",
            name="Example coin",
            symbol="EXC",
            exchange="CoinGecko",
            currency="USD",
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id="example-coin",
        )
    ]
    r = await logged_in.get(f"{BASE}/search", params={"q": "example"})
    assert r.status_code == 200, r.text
    assert r.json() == [
        {
            "kind": "etf",
            "name": "Example ETF",
            "symbol": "ABC",
            "exchange": "GER",
            # The market as people know it; the code stays the listing's identity.
            "exchange_name": "Xetra",
            "currency": "EUR",
            "isin": "IE00EXAMPLE1",
            "yahoo_symbol": "ABC.DE",
            "av_symbol": "ABC.DEX",
            "coingecko_id": None,
        },
        {
            "kind": "crypto",
            "name": "Example coin",
            "symbol": "EXC",
            "exchange": "CoinGecko",
            "exchange_name": "Crypto",
            # Coins come in the household's currency.
            "currency": "EUR",
            "isin": None,
            "yahoo_symbol": None,
            "av_symbol": None,
            "coingecko_id": "example-coin",
        },
    ]


async def test_search_says_so_when_no_source_answers(
    logged_in: httpx.AsyncClient, household: Household, pricing: FakePricing
) -> None:
    pricing.yahoo.raise_on["search"] = [PriceUnavailable("down")]
    pricing.coingecko.raise_on["search"] = [PriceUnavailable("down")]
    r = await logged_in.get(f"{BASE}/search", params={"q": "example"})
    assert r.status_code == 502


async def test_search_is_rate_limited(
    logged_in: httpx.AsyncClient, household: Household, pricing: FakePricing
) -> None:
    statuses = [
        (await logged_in.get(f"{BASE}/search", params={"q": "ex"})).status_code for _ in range(61)
    ]
    assert statuses.count(200) == service.SEARCH_RATE_PER_MINUTE == 60
    assert statuses[-1] == 429


async def test_adding_an_instrument_prices_it_at_once(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, pricing: FakePricing
) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.post(f"{BASE}/instruments", json=_listing_body(make_listing()), headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert {k: body[k] for k in ("kind", "symbol", "exchange", "exchange_name", "currency")} == {
        "kind": "etf",
        "symbol": "ABC",
        "exchange": "GER",
        "exchange_name": "Xetra",
        "currency": "EUR",
    }
    async with app.state.session_factory() as s:
        price = (
            await s.execute(select(Price).where(Price.instrument_id == uuid.UUID(body["id"])))
        ).scalar_one()
        assert price.price == Decimal("12.5") and price.is_close is False
    # Adding it again is the same instrument.
    again = await logged_in.post(
        f"{BASE}/instruments", json=_listing_body(make_listing()), headers=h
    )
    assert again.json()["id"] == body["id"]
    # An instrument alone is no holding: nothing to backfill yet.
    assert await _queued(app) == []


async def test_adding_an_instrument_survives_a_price_source_failure(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, pricing: FakePricing
) -> None:
    pricing.yahoo.default_price = None
    pricing.yahoo.raise_on["latest"] = [PriceUnavailable("down")]
    r = await logged_in.post(
        f"{BASE}/instruments", json=_listing_body(make_listing()), headers=await _csrf(logged_in)
    )
    assert r.status_code == 200, r.text
    async with app.state.session_factory() as s:
        assert (await s.execute(select(func.count()).select_from(Instrument))).scalar_one() == 1
        assert (await s.execute(select(func.count()).select_from(Price))).scalar_one() == 0


async def test_a_listing_out_of_bounds_is_refused(
    logged_in: httpx.AsyncClient, household: Household, pricing: FakePricing
) -> None:
    h = await _csrf(logged_in)
    for over in ({"kind": "bond"}, {"currency": "euro"}, {"symbol": "X" * 33}):
        body = {**_listing_body(make_listing()), **over}
        r = await logged_in.post(f"{BASE}/instruments", json=body, headers=h)
        assert r.status_code == 422, over


async def test_two_coins_that_share_a_ticker_stay_two_instruments(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    broker: Account,
    pricing: FakePricing,
) -> None:
    def coin(coin_id: str, name: str) -> Listing:
        return make_listing(
            kind="crypto",
            name=name,
            symbol="EXC",
            exchange="CoinGecko",
            currency="EUR",
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id=coin_id,
        )

    first, second = coin("example-coin", "Example Coin"), coin("other-coin", "Other Coin")
    pricing.coingecko.price(first, "100")
    pricing.coingecko.price(second, "3")
    h = await _csrf(logged_in)
    one = (await logged_in.post(f"{BASE}/instruments", json=_listing_body(first), headers=h)).json()
    two = (
        await logged_in.post(f"{BASE}/instruments", json=_listing_body(second), headers=h)
    ).json()
    assert one["id"] != two["id"]
    assert (one["coingecko_id"], two["coingecko_id"]) == ("example-coin", "other-coin")
    # The same coin again is the same instrument.
    again = await logged_in.post(f"{BASE}/instruments", json=_listing_body(second), headers=h)
    assert again.json()["id"] == two["id"]

    r = await logged_in.post(
        f"{BASE}/entries",
        json={
            "type": "buy",
            "instrument_id": two["id"],
            "account_id": str(broker.id),
            "day": "2026-10-21",
            "units": "10",
        },
        headers=h,
    )
    assert r.status_code == 200, r.text
    body = (await logged_in.get(f"{BASE}/overview")).json()
    (line,) = [ln for g in body["groups"] for ln in g["lines"]]
    # Booked against the second coin, at the second coin's price.
    assert line["instrument"]["id"] == two["id"]
    assert line["instrument"]["name"] == "Other Coin"
    assert Decimal(line["price"]["amount"]) == 3
    assert line["value"] == "30.0000"
    async with _committed(app) as s:
        held = (
            (await s.execute(select(Holding.instrument_id).where(Holding.account_id == broker.id)))
            .scalars()
            .all()
        )
        assert [str(i) for i in held] == [two["id"]]
        first_prices = (
            (
                await s.execute(
                    select(Price.price).where(Price.instrument_id == uuid.UUID(one["id"]))
                )
            )
            .scalars()
            .all()
        )
        # The first coin is untouched: its own price, nothing held.
        assert first_prices == [Decimal("100.0000000000")]


# Choosing another market


async def test_choosing_another_market_moves_the_units_and_their_history(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    broker: Account,
    listing: Instrument,
    other_listing: Listing,
    pricing: FakePricing,
) -> None:
    async with _committed(app) as s:
        wallet = await _manual(s, household, "Test wallet", manual_kind="other", amount="0")
        old = await s.get(Instrument, listing.id)
        at_broker = await s.get(Account, broker.id)
        assert old is not None and at_broker is not None
        # The broker already holds the other market's listing: the two holdings become one.
        other = await instruments.get_or_create_instrument(s, household.id, other_listing)
        moved = await _entry(s, at_broker, old, "2", date(2026, 10, 12), price="10")
        await _entry(s, at_broker, other, "1", date(2026, 10, 20))
        await _entry(s, wallet, old, "0.5", date(2026, 10, 14))
        await _price(s, old, _at(date(2026, 10, 22), 12), "9")
        other_id, moved_id = other.id, moved.id

    r = await logged_in.post(
        f"{BASE}/holdings/relist",
        json={"instrument_id": str(listing.id), "listing": _listing_body(other_listing)},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    assert r.json()["id"] == str(other_id) and r.json()["symbol"] == "ABCA"

    body = (await logged_in.get(f"{BASE}/overview")).json()
    (line,) = [line for g in body["groups"] for line in g["lines"]]
    assert line["instrument"]["id"] == str(other_id)
    assert line["units"] == "3.5000000000"
    # Priced at once from the new market: 3.5 x 12.5.
    assert line["value"] == "43.7500"
    assert [(a["display_name"], a["units"]) for a in line["accounts"]] == [
        ("Test broker", "3.0000000000"),
        ("Test wallet", "0.5000000000"),
    ]
    entries = (await logged_in.get(f"{BASE}/instruments/{other_id}/entries")).json()
    assert len(entries) == 3 and moved_id in {uuid.UUID(e["id"]) for e in entries}

    # Nothing else used the old listing: it is gone, its prices with it.
    async with app.state.session_factory() as s:
        assert await s.get(Instrument, listing.id) is None
        assert (await s.execute(select(func.count()).select_from(Holding))).scalar_one() == 2
    assert (await logged_in.get(f"{BASE}/instruments/{listing.id}/entries")).status_code == 404
    # The snapshots are recomputed from the earliest entry moved.
    assert await _queued(app) == [{"from": "2026-10-12"}]


async def test_choosing_another_market_never_moves_a_kraken_holding(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    broker: Account,
    listing: Instrument,
    other_listing: Listing,
    pricing: FakePricing,
) -> None:
    async with _committed(app) as s:
        kraken = Account(
            household_id=household.id, kind="exchange", display_name="Kraken", currency="EUR"
        )
        s.add(kraken)
        await s.flush()
        other = await instruments.get_or_create_instrument(s, household.id, other_listing)
        # Kraken holds both listings: neither holding is moved nor merged.
        s.add(
            Holding(
                account_id=kraken.id,
                instrument_id=listing.id,
                source="exchange",
                exchange_asset="XABC",
            )
        )
        s.add(
            Holding(
                account_id=kraken.id,
                instrument_id=other.id,
                source="exchange",
                exchange_asset="XABC.S",
            )
        )
        old = await s.get(Instrument, listing.id)
        at_broker = await s.get(Account, broker.id)
        assert old is not None and at_broker is not None
        await _entry(s, at_broker, old, "2", date(2026, 10, 12))

    r = await logged_in.post(
        f"{BASE}/holdings/relist",
        json={"instrument_id": str(listing.id), "listing": _listing_body(other_listing)},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    async with app.state.session_factory() as s:
        rows = (
            await s.execute(select(Holding.source, Holding.instrument_id, Holding.exchange_asset))
        ).all()
        assert sorted((src, iid == other.id, asset or "") for src, iid, asset in rows) == [
            ("exchange", False, "XABC"),
            ("exchange", True, "XABC.S"),
            ("manual", True, ""),
        ]
        # Kraken still holds the old listing, so it stays.
        assert await s.get(Instrument, listing.id) is not None


def _usd_listing() -> Listing:
    """The same invented fund, quoted in dollars on another market."""
    return make_listing(
        name="Example ETF (London, USD)",
        symbol="ABCU",
        exchange="LSE",
        currency="USD",
        yahoo_symbol="ABCU.L",
        av_symbol=None,
    )


async def test_choosing_a_market_in_another_currency_converts_the_prices_paid(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    broker: Account,
    other_listing: Listing,
    pricing: FakePricing,
) -> None:
    """Each moved entry's price and fees are converted at its own day's rate, so a $10 buy
    is never read as €10 (I5)."""
    async with _committed(app) as s:
        usd = await instruments.get_or_create_instrument(s, household.id, _usd_listing())
        at_broker = await s.get(Account, broker.id)
        assert at_broker is not None
        bought = await _entry(s, at_broker, usd, "2", date(2026, 10, 12), price="10", fees="1")
        undated = await _entry(s, at_broker, usd, "1", date(2026, 10, 14))
        # A dollar is 0.80 euro on the 12th.
        s.add(FxRate(day=date(2026, 10, 12), currency="USD", per_eur=Decimal("1.25")))
        usd_id, bought_id, undated_id = usd.id, bought.id, undated.id

    r = await logged_in.post(
        f"{BASE}/holdings/relist",
        json={"instrument_id": str(usd_id), "listing": _listing_body(other_listing)},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    async with app.state.session_factory() as s:
        moved = await s.get(LedgerEntry, bought_id)
        unpriced = await s.get(LedgerEntry, undated_id)
        assert moved is not None and unpriced is not None
        assert (moved.price, moved.fees) == (Decimal("8.0000000000"), Decimal("0.8000"))
        assert (unpriced.price, unpriced.fees) == (None, None)


async def test_choosing_a_market_in_another_currency_without_a_rate_is_refused(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    broker: Account,
    other_listing: Listing,
    pricing: FakePricing,
) -> None:
    async with _committed(app) as s:
        usd = await instruments.get_or_create_instrument(s, household.id, _usd_listing())
        at_broker = await s.get(Account, broker.id)
        assert at_broker is not None
        await _entry(s, at_broker, usd, "2", date(2026, 10, 12), price="10")
        # Rates are loaded, but none for dollars that week.
        s.add(FxRate(day=date(2026, 9, 1), currency="USD", per_eur=Decimal("1.25")))
        usd_id = usd.id

    r = await logged_in.post(
        f"{BASE}/holdings/relist",
        json={"instrument_id": str(usd_id), "listing": _listing_body(other_listing)},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == (
        "There's no exchange rate from USD to EUR for some of the entries' dates, so the prices "
        "paid can't be converted: choose a market that trades in USD"
    )
    async with app.state.session_factory() as s:
        (holding,) = (await s.execute(select(Holding))).scalars().all()
        assert holding.instrument_id == usd_id
        (row,) = (await s.execute(select(LedgerEntry))).scalars().all()
        assert row.price == Decimal("10.0000000000")


async def test_choosing_the_same_market_changes_nothing(
    logged_in: httpx.AsyncClient, household: Household, listing: Instrument, pricing: FakePricing
) -> None:
    r = await logged_in.post(
        f"{BASE}/holdings/relist",
        json={"instrument_id": str(listing.id), "listing": _listing_body(make_listing())},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    assert r.json()["id"] == str(listing.id)


# What the screens need: the next price attempt, the preview and tomorrow's units


async def test_a_never_priced_line_says_when_the_next_refresh_runs(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    seeded: Seeded,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Friday 16:30 UTC, after that hour's run: a fund waits for the 20:10 market-hours run, a
    # coin for the next hourly one. Priced lines say nothing.
    monkeypatch.setattr(service, "now", lambda: datetime(2026, 10, 23, 16, 30, tzinfo=UTC))
    async with _committed(app) as s:
        household = await s.get(Household, seeded.broker.household_id)
        assert household is not None
        coin = await _instrument(s, household, "NEW", kind="crypto")
        broker = await s.get(Account, seeded.broker.id)
        assert broker is not None
        await _entry(s, broker, coin, "1", date(2026, 9, 6))
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert _line(body, "NOP")["next_price_at"] == "2026-10-23T20:10:00Z"
    assert _line(body, "NEW")["next_price_at"] == "2026-10-23T17:10:00Z"
    assert _line(body, "EXW")["next_price_at"] is None
    assert _line(body, "CNX")["next_price_at"] is None


async def test_after_a_missed_market_slot_a_never_priced_line_waits_for_the_next_hour(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    seeded: Seeded,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Friday 16:30, but the 16:10 run was slept through: the household's quotes are from
    # 12:10, so the 17:10 run makes it up, and the fund is priced then, not at 20:10.
    from sqlalchemy import update

    monkeypatch.setattr(service, "now", lambda: datetime(2026, 10, 23, 16, 30, tzinfo=UTC))
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(Price))).scalar_one() > 0
        await s.execute(
            update(Price).values(updated_at=datetime(2026, 10, 23, 12, 10, 30, tzinfo=UTC))
        )
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert _line(body, "NOP")["next_price_at"] == "2026-10-23T17:10:00Z"


def test_the_refresh_schedule_is_one_function_for_the_job_and_the_overview() -> None:
    from finpanel.modules.investments import jobs

    friday_late = datetime(2026, 10, 23, 21, 0, tzinfo=UTC)
    assert jobs.next_refresh_at("etf", friday_late) == datetime(2026, 10, 26, 8, 10, tzinfo=UTC)
    assert jobs.next_refresh_at("crypto", friday_late) == datetime(2026, 10, 23, 21, 10, tzinfo=UTC)
    # On the dot of a run, the next one is the one after.
    run = datetime(2026, 10, 23, 16, 10, tzinfo=UTC)
    assert jobs.next_refresh_at("stock", run) == datetime(2026, 10, 23, 20, 10, tzinfo=UTC)
    for hour in range(24):
        for weekday in range(7):
            at = datetime(2026, 10, 19 + weekday, hour, 10, tzinfo=UTC)
            assert jobs.refreshes("fund", at) == (weekday < 5 and hour in (8, 12, 16, 20))
            assert jobs.refreshes("crypto", at)


async def test_preview_returns_the_cash_before_and_after_without_writing(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    payload = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "2",
        "price": "131.80",
        "fees": "1.00",
    }

    async def counts() -> list[int]:
        async with _committed(app) as s:
            return [
                (await s.execute(select(func.count()).select_from(model))).scalar_one()
                for model in (LedgerEntry, AccountBalance, JobRun, AuditLog, Holding)
            ]

    before = await counts()
    r = await logged_in.post(
        f"{BASE}/entries/preview", json=payload, headers=await _csrf(logged_in)
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "units_after": "2",
        "cash": {
            "account_id": str(broker.id),
            "currency": "EUR",
            "before": "1000.0000",
            "after": "735.4000",
        },
        "converted": False,
    }
    assert await counts() == before

    # The real save answers the same figures.
    saved = await logged_in.post(f"{BASE}/entries", json=payload, headers=await _csrf(logged_in))
    assert saved.json()["cash"]["before"] == "1000.0000"
    assert saved.json()["cash"]["after"] == "735.4000"
    # Without a price nothing moves and no cash is promised.
    r = await logged_in.post(
        f"{BASE}/entries/preview",
        json={**payload, "price": None, "fees": None, "units": "1.5"},
        headers=await _csrf(logged_in),
    )
    assert r.json() == {"units_after": "3.5", "cash": None, "converted": False}


async def test_preview_says_when_the_cost_was_converted(
    app: FastAPI, logged_in: httpx.AsyncClient, seeded: Seeded
) -> None:
    r = await logged_in.post(
        f"{BASE}/entries/preview",
        json={
            "type": "buy",
            "instrument_id": str(seeded.stock.id),
            "account_id": str(seeded.broker.id),
            "day": "2026-10-21",
            "units": "1",
            "price": "50",
        },
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    # 50 USD at 0.80 euro; the broker held 1000.
    assert r.json()["converted"] is True
    assert r.json()["cash"]["after"] == "960.0000"
    assert r.json()["units_after"] == "5"


@dataclass
class Dollars:
    broker: Account
    stock: Instrument


@pytest.fixture
async def dollars(app: FastAPI, household: Household) -> Dollars:
    """A euro broker account, a dollar stock, and no exchange rate stored yet: a new install."""
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        stock = await _instrument(s, household, "STK", kind="stock", currency="USD")
    return Dollars(broker, stock)


def _dollar_buy(d: Dollars) -> dict[str, Any]:
    return {
        "type": "buy",
        "instrument_id": str(d.stock.id),
        "account_id": str(d.broker.id),
        "day": "2026-10-21",
        "units": "2",
        "price": "50",
    }


async def test_a_foreign_buy_before_any_rate_fetches_the_rates_first(
    app: FastAPI, logged_in: httpx.AsyncClient, dollars: Dollars, fake_ecb: FakeEcb
) -> None:
    fake_ecb.days = {date(2026, 10, 21): {"USD": Decimal("1.25")}}
    h = await _csrf(logged_in)
    r = await logged_in.post(f"{BASE}/entries/preview", json=_dollar_buy(dollars), headers=h)
    assert r.status_code == 200, r.text
    # 100 USD at 0.80 euro.
    assert r.json()["cash"]["after"] == "920.0000" and r.json()["converted"] is True
    # The whole history, once: the preview kept what it fetched.
    assert fake_ecb.calls == ["history"]
    saved = await logged_in.post(f"{BASE}/entries", json=_dollar_buy(dollars), headers=h)
    assert saved.status_code == 200, saved.text
    assert saved.json()["cash"]["after"] == "920.0000"
    assert saved.json()["entries"][0]["cash_amount"] == "-80.0000"
    assert fake_ecb.calls == ["history"]


async def test_a_foreign_buy_without_a_rate_is_refused_not_saved_without_its_cash(
    app: FastAPI, logged_in: httpx.AsyncClient, dollars: Dollars, fake_ecb: FakeEcb
) -> None:
    # The ECB answers, but has no dollar rate for that week.
    fake_ecb.days = {date(2026, 9, 1): {"USD": Decimal("1.25")}}
    h = await _csrf(logged_in)
    for path in ("entries/preview", "entries"):
        r = await logged_in.post(f"{BASE}/{path}", json=_dollar_buy(dollars), headers=h)
        assert (r.status_code, r.json()["detail"]) == (
            409,
            "Exchange rates aren't loaded yet: try again in a minute",
        ), path
    async with _committed(app) as s:
        assert (await s.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 0
        balance = await banking.manual_balance(s, dollars.broker.id)
        assert balance == Decimal("1000.0000")


async def test_a_foreign_buy_is_refused_while_the_ecb_does_not_answer(
    logged_in: httpx.AsyncClient, dollars: Dollars, fake_ecb: FakeEcb
) -> None:
    async def down() -> dict[date, dict[str, Decimal]]:
        raise fx.FxUnavailable("down")

    fake_ecb.history = down  # type: ignore[method-assign]
    r = await logged_in.post(
        f"{BASE}/entries", json=_dollar_buy(dollars), headers=await _csrf(logged_in)
    )
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "The European Central Bank isn't answering: try again in a few minutes"
    )


async def test_a_foreign_buy_after_a_gap_in_the_rates_catches_them_up_first(
    app: FastAPI, logged_in: httpx.AsyncClient, dollars: Dollars, fake_ecb: FakeEcb
) -> None:
    # Rates are stored, but the newest is ten days old: the scheduled fetch stalled.
    async with _committed(app) as s:
        s.add(FxRate(day=date(2026, 10, 13), currency="USD", per_eur=Decimal("1.25")))
    fake_ecb.days = {date(2026, 10, 21): {"USD": Decimal("1.25")}}
    buy = {**_dollar_buy(dollars), "day": "2026-10-23"}
    h = await _csrf(logged_in)
    r = await logged_in.post(f"{BASE}/entries/preview", json=buy, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["cash"]["after"] == "920.0000"
    assert fake_ecb.calls == ["recent"]
    saved = await logged_in.post(f"{BASE}/entries", json=buy, headers=h)
    assert saved.status_code == 200, saved.text
    assert saved.json()["entries"][0]["cash_amount"] == "-80.0000"
    async with _committed(app) as s:
        runs = (
            await s.execute(select(JobRun.payload).where(JobRun.job_name == "investments.snapshot"))
        ).scalars()
        # The days the rates were missing are valued again.
        assert {"from": "2026-10-14"} in list(runs)


async def test_previews_in_a_row_download_the_rates_at_most_once(
    logged_in: httpx.AsyncClient, dollars: Dollars, fake_ecb: FakeEcb
) -> None:
    # The ECB answers with nothing usable: the rates stay unloaded after the first try.
    h = await _csrf(logged_in)
    for _ in range(3):
        r = await logged_in.post(f"{BASE}/entries/preview", json=_dollar_buy(dollars), headers=h)
        assert r.status_code == 409
        assert r.json()["detail"] == "Exchange rates aren't loaded yet: try again in a minute"
    assert fake_ecb.calls == ["history"]


async def test_the_rates_download_never_commits_the_callers_transaction(
    app: FastAPI, household: Household, dollars: Dollars, fake_ecb: FakeEcb
) -> None:
    fake_ecb.days = {date(2026, 10, 21): {"USD": Decimal("1.25")}}
    factory = app.state.session_factory
    async with factory() as s:
        # A write of the caller's own, in the same transaction, before the download.
        s.add(
            Account(
                household_id=household.id,
                kind="manual",
                manual_kind="other",
                display_name="Written before",
                currency="EUR",
            )
        )
        await s.flush()
        body = EntryIn.model_validate(_dollar_buy(dollars))
        got = await ledger.preview(s, household.id, body, rates=factory)
        assert got.cash is not None and got.cash.after == Decimal("920.0000")
        await s.rollback()
    assert fake_ecb.calls == ["history"]
    async with factory() as s:
        names = (await s.execute(select(Account.display_name))).scalars().all()
        assert "Written before" not in names
        # The rates themselves were committed on their own.
        assert (await s.execute(select(func.count()).select_from(FxRate))).scalar_one() == 1


async def test_preview_needs_a_session(client: httpx.AsyncClient) -> None:
    r = await client.post(f"{BASE}/entries/preview", json={})
    assert r.status_code in (401, 403)


async def test_preview_needs_a_csrf_token(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.post(f"{BASE}/entries/preview", json={})
    assert r.status_code == 403


async def test_preview_refuses_exactly_what_record_refuses(
    app: FastAPI, logged_in: httpx.AsyncClient, broker: Account, listing: Instrument
) -> None:
    h = await _csrf(logged_in)
    base = {
        "type": "buy",
        "instrument_id": str(listing.id),
        "account_id": str(broker.id),
        "day": "2026-10-21",
        "units": "1",
    }
    async with _committed(app) as s:
        archived = await _manual(s, await s.get(Household, broker.household_id), "Old broker")
        await banking.archive_account(s, ACTOR, archived.id, archived.household_id)
        archived_id = archived.id
    cases = [
        {**base, "type": "sell"},
        {**base, "day": "2026-10-25"},
        {**base, "account_id": str(archived_id)},
        {**base, "price": "1000000000", "units": "100000"},
        {**base, "account_id": str(uuid.uuid4())},
        {**base, "instrument_id": str(uuid.uuid4())},
    ]
    seen = set()
    for body in cases:
        want = await logged_in.post(f"{BASE}/entries", json=body, headers=h)
        got = await logged_in.post(f"{BASE}/entries/preview", json=body, headers=h)
        assert want.status_code >= 400, body
        assert (got.status_code, got.json()["detail"]) == (
            want.status_code,
            want.json()["detail"],
        ), body
        seen.add(got.status_code)
    assert seen == {400, 404, 409, 422}
    sale = await logged_in.post(f"{BASE}/entries/preview", json=cases[0], headers=h)
    assert sale.json()["detail"] == "You hold 0 there"
    future = await logged_in.post(f"{BASE}/entries/preview", json=cases[1], headers=h)
    assert future.json()["detail"] == "The date is in the future: pick today or an earlier day"


async def test_a_tomorrow_dated_buy_shows_as_upcoming_and_not_in_worth(
    app: FastAPI, logged_in: httpx.AsyncClient, seeded: Seeded
) -> None:
    before = (await logged_in.get(f"{BASE}/overview")).json()
    r = await logged_in.post(
        f"{BASE}/entries",
        json={
            "type": "buy",
            "instrument_id": str(seeded.etf.id),
            "account_id": str(seeded.broker.id),
            "day": "2026-10-24",
            "units": "2",
        },
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    after = (await logged_in.get(f"{BASE}/overview")).json()
    line = _line(after, "EXW")
    assert line["upcoming"]["day"] == "2026-10-24"
    assert Decimal(line["upcoming"]["units"]) == 2
    assert Decimal(line["units"]) == 2
    assert _line(before, "EXW")["upcoming"] is None
    for key in ("worth", "split", "last_30_days", "since_year"):
        assert after[key] == before[key], key
    assert _line(after, "EXW")["value"] == _line(before, "EXW")["value"]


async def test_a_holding_with_only_upcoming_units_still_has_a_line(
    app: FastAPI, logged_in: httpx.AsyncClient, seeded: Seeded
) -> None:
    async with _committed(app) as s:
        household = await s.get(Household, seeded.broker.household_id)
        assert household is not None
        fresh = await _instrument(s, household, "FRS")
        broker = await s.get(Account, seeded.broker.id)
        assert broker is not None
        await _price(s, fresh, _at(TODAY, 12), "20")
        await _entry(s, broker, fresh, "3", date(2026, 10, 24))
    body = (await logged_in.get(f"{BASE}/overview")).json()
    line = _line(body, "FRS")
    # Plain decimals, never "0E-10": the page reads them exactly, without a float.
    assert line["units"] == "0.0000000000"
    assert line["accounts"][0]["units"] == "0.0000000000"
    assert Decimal(line["value"]) == 0
    assert line["price"]["amount"] is not None
    assert Decimal(line["upcoming"]["units"]) == 3 and line["upcoming"]["day"] == "2026-10-24"
    assert body["worth"] == "1580.0000"


# A child's entries, seen from the household and from the child


async def test_a_childs_entries_are_listed_only_in_the_childs_view(
    logged_in: httpx.AsyncClient, seeded_with_child: WithChild
) -> None:
    family = seeded_with_child
    path = f"{BASE}/instruments/{family.etf.id}/entries"
    own = (await logged_in.get(path)).json()
    # The household's: its 2 at the broker, neither the child's own account nor their 1 unit.
    assert [(e["units"], e["account_id"]) for e in own] == [("2.0000000000", str(family.broker.id))]
    kids = (await logged_in.get(path, params={"owner": str(family.child)})).json()
    assert sorted((e["units"], e["account_id"]) for e in kids) == sorted(
        [
            ("1.0000000000", str(family.broker.id)),
            ("5.0000000000", str(family.childs_account.id)),
        ]
    )


async def test_the_household_view_cannot_delete_or_restore_a_childs_entry(
    app: FastAPI, logged_in: httpx.AsyncClient, seeded_with_child: WithChild
) -> None:
    family = seeded_with_child
    h = await _csrf(logged_in)
    path = f"{BASE}/instruments/{family.etf.id}/entries"
    kids = (await logged_in.get(path, params={"owner": str(family.child)})).json()
    for entry in kids:
        r = await logged_in.delete(f"{BASE}/entries/{entry['id']}", headers=h)
        assert (r.status_code, r.json()["detail"]) == (404, "Entry not found"), entry
    # Nothing moved.
    again = (await logged_in.get(path, params={"owner": str(family.child)})).json()
    assert [e["id"] for e in again] == [e["id"] for e in kids]

    # From the child's view, the one in their own account can go, and come back only there.
    [mine] = [e for e in kids if e["account_id"] == str(family.childs_account.id)]
    child = {"owner": str(family.child)}
    r = await logged_in.delete(f"{BASE}/entries/{mine['id']}", params=child, headers=h)
    assert r.status_code == 200, r.text
    deleted = r.json()
    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, headers=h)
    assert (r.status_code, r.json()["detail"]) == (404, "Entry not found")
    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, params=child, headers=h)
    assert r.status_code == 200, r.text
    # Their unit at the household's broker is theirs by the entry alone: it goes from their view
    # too, and its undo puts it back as theirs.
    [theirs] = [e for e in kids if e["account_id"] == str(family.broker.id)]
    r = await logged_in.delete(f"{BASE}/entries/{theirs['id']}", params=child, headers=h)
    assert r.status_code == 200, r.text
    deleted = r.json()
    assert deleted["owner_child_id"] == str(family.child)
    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, headers=h)
    assert (r.status_code, r.json()["detail"]) == (404, "Entry not found")
    # Only while children's savings is on: it would count on no page.
    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, params=child, headers=h)
    assert r.status_code == 409, r.text
    r = await logged_in.put("/api/v1/household/children/enabled", json={"enabled": True}, headers=h)
    assert r.status_code == 200, r.text
    r = await logged_in.post(f"{BASE}/entries/restore", json=deleted, params=child, headers=h)
    assert (r.status_code, r.json()["owner_child_id"]) == (200, str(family.child))
    # A child that isn't the household's is no view at all.
    r = await logged_in.delete(
        f"{BASE}/entries/{mine['id']}", params={"owner": str(uuid.uuid4())}, headers=h
    )
    assert r.status_code == 404


async def test_the_overview_reads_a_partial_sale_as_money_out(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "EXW")
        await _entry(s, broker, etf, "10", date(2026, 8, 1), price="10")
        await _entry(s, broker, etf, "-2", date(2026, 9, 30), price="10")
        await _entry(s, broker, etf, "-3", date(2026, 10, 10), price="12")
        await _price(s, etf, _at(date(2026, 8, 1), 20), "10", close=True)
        await _price(s, etf, _at(date(2026, 10, 10), 20), "12", close=True)
        await _price(s, etf, _at(TODAY, 15), "15")
        await valuation.write_snapshots(s, household.id, date(2026, 9, 30), date(2026, 10, 22))
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert body["worth"] == "75.0000"
    assert body["last_30_days"] == {
        "base_day": "2026-09-30",
        "change": "-5.0000",
        # The market's 31 on the 80 held at the base, never the -6.25% the sale makes it.
        "pct": "38.75",
        "added": "-36.0000",
        "left_out": 0,
    }


# Refresh prices (Ruling 52)

REFRESH = f"{BASE}/prices/refresh"


async def _run(app: FastAPI, run_id: str) -> JobRun:
    async with app.state.session_factory() as s:
        run = await s.get(JobRun, uuid.UUID(run_id))
        assert run is not None
        return run


async def _set_run(app: FastAPI, run_id: str, **values: Any) -> None:
    async with _committed(app) as s:
        run = await s.get(JobRun, uuid.UUID(run_id))
        assert run is not None
        for name, value in values.items():
            setattr(run, name, value)


async def test_refresh_prices_queues_a_forced_run_for_the_household(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    before = (await logged_in.get(f"{BASE}/overview")).json()
    assert before["next_refresh_allowed_at"] is None

    r = await logged_in.post(REFRESH, headers=await _csrf(logged_in))
    assert r.status_code == 202, r.text
    run = r.json()
    assert (run["job_name"], run["status"]) == ("investments.refresh_prices", "queued")
    assert run["payload"] == {"household_id": str(household.id), "force": True}
    stored = await _run(app, run["id"])
    assert stored.status == "queued"


async def test_a_second_click_follows_the_run_already_queued_or_running(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    h = await _csrf(logged_in)
    first = (await logged_in.post(REFRESH, headers=h)).json()
    again = await logged_in.post(REFRESH, headers=h)
    assert again.status_code == 202 and again.json()["id"] == first["id"]

    await _set_run(app, first["id"], status="running", started_at=NOW)
    running = await logged_in.post(REFRESH, headers=h)
    assert running.status_code == 202, running.text
    assert (running.json()["id"], running.json()["status"]) == (first["id"], "running")
    async with app.state.session_factory() as s:
        count = (
            await s.execute(
                select(func.count())
                .select_from(JobRun)
                .where(JobRun.job_name == "investments.refresh_prices")
            )
        ).scalar_one()
    assert count == 1


async def test_two_clicks_at_once_queue_one_run(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    """The per-household lock: the second request waits for the first's commit, then follows
    its run instead of queuing another (202 with the same id, never a 429)."""
    import asyncio

    async def click() -> uuid.UUID:
        async with app.state.session_factory() as s:
            run = await service.refresh_prices_now(s, household.id)
            await s.commit()
            return run.id

    ids = await asyncio.gather(click(), click())
    assert ids[0] == ids[1]
    async with app.state.session_factory() as s:
        count = (
            await s.execute(
                select(func.count())
                .select_from(JobRun)
                .where(JobRun.job_name == "investments.refresh_prices")
            )
        ).scalar_one()
    assert count == 1


async def test_refresh_prices_waits_five_minutes_from_the_last_forced_runs_start(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    h = await _csrf(logged_in)
    first = (await logged_in.post(REFRESH, headers=h)).json()
    started = datetime(2026, 10, 23, 15, 59, tzinfo=UTC)  # a minute before now
    await _set_run(
        app, first["id"], status="success", started_at=started, finished_at=NOW, metadata_={}
    )

    r = await logged_in.post(REFRESH, headers=h)
    assert r.status_code == 429, r.text
    assert r.headers["Retry-After"] == "240"
    problem = r.json()
    assert problem["type"].endswith("/rate-limited")
    assert datetime.fromisoformat(problem["retry_at"]) == datetime(2026, 10, 23, 16, 4, tzinfo=UTC)
    assert problem["detail"]
    # The overview says the same, so the button is disabled without asking.
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert body["next_refresh_allowed_at"] == "2026-10-23T16:04:00Z"

    # Five minutes after it started, a click queues a new run; the overview has no wait.
    await _set_run(app, first["id"], started_at=datetime(2026, 10, 23, 15, 55, tzinfo=UTC))
    assert (await logged_in.get(f"{BASE}/overview")).json()["next_refresh_allowed_at"] is None
    later = await logged_in.post(REFRESH, headers=h)
    assert later.status_code == 202, later.text
    assert later.json()["id"] != first["id"]


async def test_the_hourly_run_never_starts_the_cooldown(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    """Only a click's forced run counts: the scheduled run (no payload) is the same job, and
    neither follows it nor waits on it."""
    async with _committed(app) as s:
        s.add(
            JobRun(
                job_name="investments.refresh_prices",
                status="running",
                started_at=NOW,
                payload={},
            )
        )
    assert (await logged_in.get(f"{BASE}/overview")).json()["next_refresh_allowed_at"] is None
    r = await logged_in.post(REFRESH, headers=await _csrf(logged_in))
    assert r.status_code == 202, r.text
    assert r.json()["payload"]["force"] is True
