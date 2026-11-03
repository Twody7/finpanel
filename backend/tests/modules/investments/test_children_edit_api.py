"""Edit units with children through the API, and the guarantee that goes with it: units moved
to a child count on that child's page only, never on a household screen. Also Buy on a coin held
at Kraken alone.

The app's own sessions serve these routes, so what a test sets up is committed (`_committed`)
and the household fixture's TRUNCATE clears it. Today and now are fixed; names and figures are
invented.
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
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import jobs, ledger, service, valuation
from finpanel.modules.investments.models import (
    Holding,
    Instrument,
    InvestmentMonthClose,
    LedgerEntry,
    Price,
)
from finpanel.modules.jobs.models import JobRun
from finpanel.worker.runner import JobContext
from tests.modules.investments.conftest import FakeEcb, FakePricing

TODAY = date(2026, 10, 23)
NOW = datetime(2026, 10, 23, 16, 0, tzinfo=UTC)
ACTOR = uuid.uuid4()
BASE = "/api/v1/investments"
# The day units move to the child.
MOVED = date(2026, 10, 10)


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


async def _children_on(client: httpx.AsyncClient, enabled: bool = True) -> None:
    r = await client.put(
        "/api/v1/household/children/enabled",
        json={"enabled": enabled},
        headers=await _csrf(client),
    )
    assert r.status_code == 200, r.text


async def _manual(
    s: AsyncSession,
    household: Household,
    name: str,
    *,
    manual_kind: str = "broker_cash",
    owner: uuid.UUID | None = None,
) -> Account:
    account = await banking.create_manual_account(
        s,
        household_id=household.id,
        actor_id=ACTOR,
        display_name=name,
        manual_kind=manual_kind,
        currency="EUR",
        amount=Decimal("1000.0000"),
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
        exchange="CRYPTO" if kind in ("crypto", "other") else "AMS",
        currency="EUR",
        yahoo_symbol=f"{symbol}.AS" if kind == "etf" else None,
        coingecko_id=f"coin-{symbol.lower()}" if kind == "crypto" else None,
    )
    s.add(instrument)
    await s.flush()
    return instrument


async def _price(s: AsyncSession, instrument: Instrument, day: date, price: str) -> None:
    close = day < TODAY
    s.add(
        Price(
            instrument_id=instrument.id,
            as_of=datetime.combine(day, time(23, 59, 59) if close else time(15), UTC),
            day=day,
            price=Decimal(price),
            currency=instrument.currency,
            provider="history" if close else "yahoo",
            is_close=close,
        )
    )
    await s.flush()


def _line(body: dict[str, Any], symbol: str) -> dict[str, Any]:
    (found,) = [
        line
        for group in body["groups"]
        for line in group["lines"]
        if line["instrument"]["symbol"] == symbol
    ]
    return found


def _symbols(body: dict[str, Any]) -> list[str]:
    return [line["instrument"]["symbol"] for g in body["groups"] for line in g["lines"]]


@dataclass
class Family:
    broker: Account
    gix: Instrument
    mira: uuid.UUID
    leo: uuid.UUID


@pytest.fixture
async def family(app: FastAPI, household: Household, logged_in: httpx.AsyncClient) -> Family:
    """Ten GIX of the household's at its broker since August, at a flat 10; two children (Mira
    first); snapshots written up to yesterday; children's savings on."""
    async with _committed(app) as s:
        mira = HouseholdChild(household_id=household.id, name="Mira")
        s.add(mira)
        await s.flush()
        leo = HouseholdChild(household_id=household.id, name="Leo")
        s.add(leo)
        broker = await _manual(s, household, "Test broker")
        gix = await _instrument(s, household, "GIX")
        holding = Holding(account_id=broker.id, instrument_id=gix.id, source="manual")
        s.add(holding)
        await s.flush()
        s.add(
            LedgerEntry(
                holding_id=holding.id,
                day=date(2026, 8, 1),
                type="buy",
                units=Decimal(10),
                price=Decimal(10),
                source="manual",
            )
        )
        await _price(s, gix, date(2026, 8, 1), "10")
        await _price(s, gix, TODAY, "10")
        await s.flush()
        await valuation.write_snapshots(s, household.id, date(2026, 9, 20), date(2026, 10, 22))
        found = Family(broker, gix, mira.id, leo.id)
    await _children_on(logged_in)
    return found


def _move(family: Family, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "type": "adjust",
        "instrument_id": str(family.gix.id),
        "account_id": str(family.broker.id),
        "day": MOVED.isoformat(),
        "units": "0",
        "children": [{"child_id": str(family.mira), "units": "2"}],
        "note": "For Mira's savings",
    }
    body.update(over)
    return body


async def _record(client: httpx.AsyncClient, body: dict[str, Any]) -> dict[str, Any]:
    r = await client.post(f"{BASE}/entries", json=body, headers=await _csrf(client))
    assert r.status_code == 200, r.text
    out: dict[str, Any] = r.json()
    return out


# Who holds what in one account


async def test_owners_lists_the_household_and_every_child(
    logged_in: httpx.AsyncClient, family: Family
) -> None:
    path = f"{BASE}/instruments/{family.gix.id}/owners"
    r = await logged_in.get(path, params={"account_id": str(family.broker.id)})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.json() == {
        "account_id": str(family.broker.id),
        "household": "10.0000000000",
        # Every child, oldest first, a child holding nothing there included.
        "children": [
            {"child_id": str(family.mira), "units": "0.0000000000"},
            {"child_id": str(family.leo), "units": "0.0000000000"},
        ],
    }
    # Children's savings off: the household's units only.
    await _children_on(logged_in, False)
    body = (await logged_in.get(path, params={"account_id": str(family.broker.id)})).json()
    assert (body["household"], body["children"]) == ("10.0000000000", [])

    await _children_on(logged_in)
    await _record(logged_in, _move(family))
    # Units dated after today aren't held yet: the overview's figure.
    await _record(logged_in, _move(family, day="2026-10-24", units="1", children=[]))
    body = (await logged_in.get(path, params={"account_id": str(family.broker.id)})).json()
    assert body["household"] == "8.0000000000"
    assert body["children"] == [
        {"child_id": str(family.mira), "units": "2.0000000000"},
        {"child_id": str(family.leo), "units": "0.0000000000"},
    ]


async def test_owners_refuses_a_childs_account_an_exchange_and_strangers(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, family: Family
) -> None:
    async with _committed(app) as s:
        theirs = await _manual(s, household, "Mira savings", owner=family.mira)
        kraken = Account(
            household_id=household.id,
            kind="exchange",
            provider_name="Kraken",
            display_name="Kraken",
            currency="EUR",
            in_expenses=False,
        )
        s.add(kraken)
    path = f"{BASE}/instruments/{family.gix.id}/owners"
    r = await logged_in.get(path, params={"account_id": str(theirs.id)})
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "This account is in Mira's name: everything in it is theirs",
    )
    r = await logged_in.get(path, params={"account_id": str(kraken.id)})
    assert (r.status_code, r.json()["detail"]) == (409, ledger.FROM_KRAKEN)
    r = await logged_in.get(path, params={"account_id": str(uuid.uuid4())})
    assert r.status_code == 404
    r = await logged_in.get(
        f"{BASE}/instruments/{uuid.uuid4()}/owners", params={"account_id": str(family.broker.id)}
    )
    assert r.status_code == 404
    r = await logged_in.get(path)
    assert r.status_code == 422
    # Another household's view of these ids: not found, as if they didn't exist.
    async with app.state.session_factory() as s:
        with pytest.raises(NotFound):
            await service.owner_units(
                s, uuid.uuid4(), family.gix.id, family.broker.id, children_on=True
            )


# A move, and the guarantee: the child's units are on the child's page only


async def test_units_moved_to_a_child_leave_every_household_figure(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    before = (await logged_in.get(f"{BASE}/overview")).json()
    assert before["worth"] == "100.0000"
    cash = (await logged_in.get("/api/v1/accounts")).json()

    preview = await logged_in.post(
        f"{BASE}/entries/preview", json=_move(family), headers=await _csrf(logged_in)
    )
    assert preview.status_code == 200, preview.text
    assert preview.json() == {
        "units_after": "8",
        "cash": None,
        "converted": False,
        "children_after": [{"child_id": str(family.mira), "units_after": "2"}],
    }
    saved = await _record(logged_in, _move(family))
    assert saved["cash"] is None
    assert [(e["owner_child_id"], e["units"], e["note"]) for e in saved["entries"]] == [
        (None, "-2.0000000000", "For Mira's savings"),
        (str(family.mira), "2.0000000000", "For Mira's savings"),
    ]

    # The household's page: the line, its account, the worth, the split, the groups, each
    # account's value (the Accounts tab's "Holds … in investments") and the change figures
    # (Home's Investments tile too) count its own 8 only. The 2 left as money taken out, at
    # that day's price: the market's % is untouched.
    r = await logged_in.get(f"{BASE}/overview")
    body = r.json()
    gix = _line(body, "GIX")
    assert (gix["units"], gix["value"]) == ("8.0000000000", "80.0000")
    assert [(a["account_id"], a["units"]) for a in gix["accounts"]] == [
        (str(family.broker.id), "8.0000000000")
    ]
    assert body["worth"] == "80.0000"
    assert body["split"] == [{"kind": "etf", "value": "80.0000", "pct": "100.00"}]
    assert [(g["kind"], g["value"]) for g in body["groups"]] == [("etf", "80.0000")]
    assert body["accounts"] == [{"account_id": str(family.broker.id), "value": "80.0000"}]
    for change in (body["last_30_days"], body["since_year"]):
        assert (change["change"], change["added"], change["pct"]) == (
            "-20.0000",
            "-20.0000",
            "0.00",
        )
    assert str(family.mira) not in r.text and "Mira" not in r.text
    # Recent activity lists buys and sales only: a move is neither, on either page.
    recent = (await logged_in.get(f"{BASE}/entries/recent")).json()["items"]
    assert [(e["type"], e["units"]) for e in recent] == [("buy", "10.0000000000")]
    kids_recent = await logged_in.get(f"{BASE}/entries/recent", params={"owner": str(family.mira)})
    assert kids_recent.json()["items"] == []
    # History: each page its own side of the move.
    path = f"{BASE}/instruments/{family.gix.id}/entries"
    own = (await logged_in.get(path)).json()
    assert [(e["type"], e["units"], e["owner_child_id"]) for e in own] == [
        ("adjust", "-2.0000000000", None),
        ("buy", "10.0000000000", None),
    ]
    kids = (await logged_in.get(path, params={"owner": str(family.mira)})).json()
    assert [(e["type"], e["units"]) for e in kids] == [("adjust", "2.0000000000")]
    # The cash is the household's as it was: Cash available on Home and the Accounts tab.
    assert (await logged_in.get("/api/v1/accounts")).json() == cash

    # Mira's page has them, as money put in.
    child = (await logged_in.get(f"{BASE}/overview", params={"owner": str(family.mira)})).json()
    mine = _line(child, "GIX")
    assert (mine["units"], mine["value"]) == ("2.0000000000", "20.0000")
    assert child["worth"] == "20.0000"
    assert child["owned_accounts"] == []
    for change in (child["last_30_days"], child["since_year"]):
        assert (change["change"], change["added"], change["pct"]) == ("20.0000", "20.0000", "0.00")
    # Leo has nothing.
    leo = (await logged_in.get(f"{BASE}/overview", params={"owner": str(family.leo)})).json()
    assert leo["groups"] == [] and leo["worth"] == "0.0000"

    # The snapshots are rewritten from the move's day.
    async with app.state.session_factory() as s:
        queued = (
            (await s.execute(select(JobRun.payload).where(JobRun.job_name == valuation.JOB_NAME)))
            .scalars()
            .all()
        )
    assert {"from": MOVED.isoformat()} in queued

    # Undo, from the household's page, takes back both sides.
    r = await logged_in.post(
        f"{BASE}/entries/undo",
        json={"entry_ids": [e["id"] for e in saved["entries"]]},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    assert len(r.json()) == 2
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert (body["worth"], _line(body, "GIX")["units"]) == ("100.0000", "10.0000000000")
    child = (await logged_in.get(f"{BASE}/overview", params={"owner": str(family.mira)})).json()
    assert child["groups"] == []


async def test_moving_everything_to_a_child_leaves_a_sold_out_line_to_move_back(
    logged_in: httpx.AsyncClient, family: Family
) -> None:
    await _record(
        logged_in, _move(family, children=[{"child_id": str(family.mira), "units": "10"}])
    )
    body = (await logged_in.get(f"{BASE}/overview")).json()
    gix = _line(body, "GIX")
    assert gix["sold_out"] is True and gix["can_buy_more"] is False
    assert body["worth"] == "0.0000"
    # Still a by-hand account: Edit units can bring the units back.
    assert [a["by_hand"] for a in gix["accounts"]] == [True]
    back = _move(
        family, day=TODAY.isoformat(), children=[{"child_id": str(family.mira), "units": "-4"}]
    )
    await _record(logged_in, back)
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert (_line(body, "GIX")["units"], body["worth"]) == ("4.0000000000", "40.0000")
    child = (await logged_in.get(f"{BASE}/overview", params={"owner": str(family.mira)})).json()
    assert _line(child, "GIX")["units"] == "6.0000000000"


async def test_a_move_a_child_cant_afford_is_refused_naming_them(
    logged_in: httpx.AsyncClient, family: Family
) -> None:
    r = await logged_in.post(
        f"{BASE}/entries",
        json=_move(family, children=[{"child_id": str(family.mira), "units": "-1"}]),
        headers=await _csrf(logged_in),
    )
    assert (r.status_code, r.json()["detail"]) == (409, "Mira holds 0 there")
    # Which row it is about, apart from the words.
    assert r.json()["child_id"] == str(family.mira)
    await _children_on(logged_in, False)
    r = await logged_in.post(f"{BASE}/entries", json=_move(family), headers=await _csrf(logged_in))
    assert (r.status_code, r.json()["detail"]) == (409, ledger.CHILDREN_OFF)


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def test_a_move_into_a_closed_month_freezes_it_again_without_the_childs_units(
    app: FastAPI,
    household: Household,
    logged_in: httpx.AsyncClient,
    family: Family,
    fake_pricing: FakePricing,
    fake_ecb: FakeEcb,
) -> None:
    async with _committed(app) as s:
        await valuation.write_snapshots(s, household.id, date(2026, 9, 1), date(2026, 9, 30))
        await valuation.freeze_month(s, household.id, date(2026, 9, 1))
    await _record(logged_in, _move(family, day="2026-09-15"))
    async with app.state.session_factory() as s:
        run = (
            await s.execute(
                select(JobRun).where(
                    JobRun.job_name == valuation.JOB_NAME, JobRun.status == "queued"
                )
            )
        ).scalar_one()
    assert run.payload == {"from": "2026-09-15"}
    assert (await jobs.snapshot(_ctx(app), run.payload))["status"] == "ok"
    async with app.state.session_factory() as s:
        close = (await s.execute(select(InvestmentMonthClose))).scalar_one()
    # The Monthly plan's close: the household's 8, never Mira's 2.
    assert (close.month, close.value) == (date(2026, 9, 1), Decimal("80.0000"))


# Buy on a coin held at Kraken alone


async def _kraken(s: AsyncSession, household: Household) -> Account:
    account = Account(
        household_id=household.id,
        kind="exchange",
        provider_name="Kraken",
        display_name="Kraken",
        currency="EUR",
        in_expenses=False,
    )
    s.add(account)
    await s.flush()
    return account


async def test_a_coin_held_at_kraken_alone_can_be_bought_into_another_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with _committed(app) as s:
        kraken = await _kraken(s, household)
        wallet = await _manual(s, household, "Test wallet", manual_kind="other")
        btc = await _instrument(s, household, "BTC", kind="crypto")
        odd = await _instrument(s, household, "ODD", kind="other")
        await _price(s, btc, TODAY, "30000")
        await ledger.record_exchange(
            s,
            household.id,
            kraken.id,
            [
                ledger.ExchangeUnits(btc.id, "XXBT", Decimal("0.5")),
                ledger.ExchangeUnits(odd.id, "ODD", Decimal("3")),
            ],
        )
    body = (await logged_in.get(f"{BASE}/overview")).json()
    coin = _line(body, "BTC")
    assert coin["can_buy_more"] is True
    assert [a["by_hand"] for a in coin["accounts"]] == [False]
    # A code no price source knows keeps no Buy.
    assert _line(body, "ODD")["can_buy_more"] is False

    r = await logged_in.post(
        f"{BASE}/entries",
        json={
            "type": "buy",
            "instrument_id": str(btc.id),
            "account_id": str(wallet.id),
            "day": TODAY.isoformat(),
            "units": "0.1",
            "price": "30000",
        },
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    # A wallet holds the units, never the money.
    assert r.json()["cash"] is None
    coin = _line((await logged_in.get(f"{BASE}/overview")).json(), "BTC")
    assert coin["units"] == "0.6000000000"
    assert sorted((a["display_name"], a["units"], a["by_hand"]) for a in coin["accounts"]) == [
        ("Kraken", "0.5000000000", False),
        ("Test wallet", "0.1000000000", True),
    ]

    # Kraken's next sync is Kraken's units alone: the wallet's stay.
    async with _committed(app) as s:
        await ledger.record_exchange(
            s, household.id, kraken.id, [ledger.ExchangeUnits(btc.id, "XXBT", Decimal("0.2"))]
        )
    coin = _line((await logged_in.get(f"{BASE}/overview")).json(), "BTC")
    assert sorted((a["display_name"], a["units"]) for a in coin["accounts"]) == [
        ("Kraken", "0.2000000000"),
        ("Test wallet", "0.1000000000"),
    ]


async def test_a_coin_kraken_sold_out_offers_no_buy(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with _committed(app) as s:
        kraken = await _kraken(s, household)
        btc = await _instrument(s, household, "BTC", kind="crypto")
        await _price(s, btc, TODAY, "30000")
        await ledger.record_exchange(
            s, household.id, kraken.id, [ledger.ExchangeUnits(btc.id, "XXBT", Decimal("0.5"))]
        )
    async with _committed(app) as s:
        # Reported no more: taken to nothing, listed as sold out.
        await ledger.record_exchange(s, household.id, kraken.id, [])
    coin = _line((await logged_in.get(f"{BASE}/overview")).json(), "BTC")
    assert (coin["sold_out"], coin["can_buy_more"]) == (True, False)


async def test_a_shared_buy_and_a_childs_own_account_stay_off_the_households_screens(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, family: Family
) -> None:
    async with _committed(app) as s:
        savings = await _manual(s, household, "Mira savings", owner=family.mira)
    await _record(
        logged_in,
        {
            "type": "buy",
            "instrument_id": str(family.gix.id),
            "account_id": str(family.broker.id),
            "day": MOVED.isoformat(),
            "units": "3",
            "price": "10",
            "children": [{"child_id": str(family.mira), "units": "1"}],
        },
    )
    # Recent activity: the household's share of the buy, and Mira's on her page only.
    recent = (await logged_in.get(f"{BASE}/entries/recent")).json()["items"]
    assert [(e["units"], e["owner_child_id"]) for e in recent] == [
        ("2.0000000000", None),
        ("10.0000000000", None),
    ]
    kids = await logged_in.get(f"{BASE}/entries/recent", params={"owner": str(family.mira)})
    assert [(e["units"], e["owner_child_id"]) for e in kids.json()["items"]] == [
        ("1.0000000000", str(family.mira))
    ]
    # Mira's own account is no household figure: the overview leaves it out, and the accounts
    # list marks it as hers, which Home's Cash available and the Accounts tab leave out
    # (`home/balances.ts` `householdAccounts`, tested in balances.test.ts).
    body = (await logged_in.get(f"{BASE}/overview")).json()
    assert str(savings.id) not in str(body)
    listed = {a["id"]: a for a in (await logged_in.get("/api/v1/accounts")).json()}
    assert listed[str(savings.id)]["owner_child_id"] == str(family.mira)
    assert listed[str(family.broker.id)]["owner_child_id"] is None
    child = (await logged_in.get(f"{BASE}/overview", params={"owner": str(family.mira)})).json()
    assert [a["account_id"] for a in child["owned_accounts"]] == [str(savings.id)]
