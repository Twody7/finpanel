"""Recent buys and sales (`GET /investments/entries/recent`): a child's page lists the last few,
and "See all history" pages through the rest with a cursor.

What a test sets up is committed (`_committed`) and the household fixture's TRUNCATE clears it.
Every figure is invented.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments.models import Instrument
from tests.modules.investments.test_api import _committed, _entry, _instrument, _manual

RECENT = "/api/v1/investments/entries/recent"


@dataclass
class Family:
    broker: Account
    etf: Instrument
    coin: Instrument
    alex: uuid.UUID
    sam: uuid.UUID
    alex_account: Account
    # Entry ids by what they are.
    ids: dict[str, uuid.UUID]


async def _child(s: Any, household: Household, name: str) -> uuid.UUID:
    child = HouseholdChild(household_id=household.id, name=name)
    s.add(child)
    await s.flush()
    return child.id


@pytest.fixture
async def family(app: FastAPI, household: Household) -> Family:
    """The household's broker, Alex with an account of their own, and Sam. Entries: the
    household's own at the broker, Alex's at the broker and in their account (one written with
    no owner, so it is the account's), and Sam's at the broker."""
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "EXW")
        coin = await _instrument(s, household, "CNX", kind="crypto")
        alex = await _child(s, household, "Alex")
        sam = await _child(s, household, "Sam")
        alex_account = await _manual(s, household, "Alex savings", owner=alex)
        ids = {
            "ours": (await _entry(s, broker, etf, "2", date(2026, 9, 1), price="100")).id,
            "alex_at_broker": (
                await _entry(s, broker, etf, "1", date(2026, 9, 2), price="100", owner=alex)
            ).id,
            "alex_account": (
                await _entry(s, alex_account, coin, "0.5", date(2026, 9, 3), price="200")
            ).id,
            "sam_at_broker": (
                await _entry(s, broker, coin, "0.25", date(2026, 9, 4), owner=sam)
            ).id,
        }
    return Family(broker, etf, coin, alex, sam, alex_account, ids)


async def _recent(client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
    r = await client.get(RECENT, params={k: str(v) for k, v in params.items()})
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


def _ids(body: dict[str, Any]) -> list[str]:
    return [e["id"] for e in body["items"]]


async def _row(
    app: FastAPI,
    account: Account,
    instrument: Instrument,
    day: date,
    *,
    type: str = "buy",
    units: str = "1",
    owner: uuid.UUID | None = None,
    created_at: datetime | None = None,
    cash: str | None = None,
) -> uuid.UUID:
    """A ledger row of any type, written straight to the table."""
    async with _committed(app) as s:
        row = await _entry(s, account, instrument, "1", day, owner=owner)
        row.type = type
        row.units = Decimal(units)
        if cash is not None:
            row.cash_amount = Decimal(cash)
            row.cash_currency = "EUR"
        if created_at is not None:
            row.created_at = created_at
        await s.flush()
        return row.id


async def test_the_household_sees_its_own_and_a_child_theirs_never_anothers(
    logged_in: httpx.AsyncClient, family: Family
) -> None:
    ours = await _recent(logged_in, limit=50)
    assert _ids(ours) == [str(family.ids["ours"])]

    alex = await _recent(logged_in, owner=family.alex, limit=50)
    # Newest first: their account's entry (the account's, with no owner), then theirs at the
    # broker. Never the household's own, never Sam's.
    assert _ids(alex) == [str(family.ids["alex_account"]), str(family.ids["alex_at_broker"])]

    sam = await _recent(logged_in, owner=family.sam, limit=50)
    assert _ids(sam) == [str(family.ids["sam_at_broker"])]


async def test_another_childs_entry_in_a_childs_account_is_never_listed(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    # Sam's old entry in what is now Alex's account counts for nobody (review I2).
    sams = await _row(app, family.alex_account, family.etf, date(2026, 9, 10), owner=family.sam)
    for owner in (family.alex, family.sam):
        assert str(sams) not in _ids(await _recent(logged_in, owner=owner, limit=50))
    assert str(sams) not in _ids(await _recent(logged_in, limit=50))


async def test_only_buys_and_sales_are_activity(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    sale = await _row(
        app, family.broker, family.etf, date(2026, 9, 20), type="sell", units="-1", cash="105.00"
    )
    await _row(app, family.broker, family.etf, date(2026, 9, 21), type="adjust", units="0.5")
    await _row(app, family.broker, family.etf, date(2026, 9, 22), type="opening", units="3")
    body = await _recent(logged_in, limit=50)
    assert _ids(body) == [str(sale), str(family.ids["ours"])]
    assert [e["type"] for e in body["items"]] == ["sell", "buy"]


async def test_each_entry_carries_its_instrument_and_its_signed_cash(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    sale = await _row(
        app, family.broker, family.coin, date(2026, 9, 20), type="sell", units="-0.1", cash="21.50"
    )
    first, second = (await _recent(logged_in, limit=2))["items"]
    assert first["id"] == str(sale)
    assert first["units"] == "-0.1000000000"
    assert first["cash_amount"] == "21.5000" and first["cash_currency"] == "EUR"
    assert first["account_name"] == "Test broker"
    instrument = first["instrument"]
    assert instrument["id"] == str(family.coin.id)
    assert instrument["symbol"] == "CNX" and instrument["name"] == "Example CNX"
    assert instrument["kind"] == "crypto" and instrument["currency"] == "EUR"
    assert instrument["has_logo"] is False
    # Nothing recorded in cash: no amount, never one made up from price x units.
    assert second["id"] == str(family.ids["ours"])
    assert second["price"] == "100.0000000000"
    assert second["cash_amount"] is None and second["cash_currency"] is None


async def test_newest_first_by_day_then_when_it_was_recorded_then_id(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    day = date(2026, 10, 1)
    early = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
    late = datetime(2026, 10, 1, 18, 0, tzinfo=UTC)
    a = await _row(app, family.broker, family.etf, day, created_at=early)
    b = await _row(app, family.broker, family.etf, day, created_at=late)
    # The same instant: the larger id first.
    c = await _row(app, family.broker, family.coin, day, created_at=late)
    d = await _row(app, family.broker, family.coin, date(2026, 9, 30), created_at=late)
    tied = sorted([b, c], reverse=True)
    body = await _recent(logged_in, limit=50)
    assert _ids(body)[:5] == [str(x) for x in [*tied, a, d, family.ids["ours"]]]


async def test_four_by_default_and_the_limit_stays_within_one_to_fifty(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    for n in range(5):
        await _row(app, family.broker, family.etf, date(2026, 10, 1 + n))
    body = await _recent(logged_in)
    assert len(body["items"]) == 4
    assert body["next"] is not None
    assert len((await _recent(logged_in, limit=50))["items"]) == 6
    assert len((await _recent(logged_in, limit=1))["items"]) == 1
    for bad in ("0", "51", "-1", "four"):
        r = await logged_in.get(RECENT, params={"limit": bad})
        assert r.status_code == 422, (bad, r.text)


async def test_the_cursor_pages_through_with_no_gap_and_no_repeat(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    # Seven of Alex's, three of them on one day and two at one instant.
    same = datetime(2026, 10, 5, 12, 0, tzinfo=UTC)
    for n in range(4):
        await _row(app, family.alex_account, family.etf, date(2026, 10, 1 + n))
    for _ in range(2):
        await _row(app, family.alex_account, family.coin, date(2026, 10, 5), created_at=same)
    await _row(app, family.alex_account, family.coin, date(2026, 10, 5))
    everything = _ids(await _recent(logged_in, owner=family.alex, limit=50))
    assert len(everything) == 9

    seen: list[str] = []
    before: str | None = None
    pages = 0
    while True:
        params: dict[str, Any] = {"owner": family.alex, "limit": 4}
        if before is not None:
            params["before"] = before
        page = await _recent(logged_in, **params)
        seen.extend(_ids(page))
        pages += 1
        before = page["next"]
        if before is None:
            break
    assert seen == everything
    assert pages == 3


async def test_the_last_page_says_there_is_no_next(
    logged_in: httpx.AsyncClient, family: Family
) -> None:
    body = await _recent(logged_in, owner=family.alex, limit=2)
    assert len(body["items"]) == 2 and body["next"] is None


async def test_a_holding_sold_out_long_ago_still_shows_its_buy_and_sale(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    gone = await _instrument_committed(app, family, "OLD")
    buy = await _row(app, family.alex_account, gone, date(2026, 3, 1), units="2")
    sale = await _row(app, family.alex_account, gone, date(2026, 4, 1), type="sell", units="-2")
    listed = _ids(await _recent(logged_in, owner=family.alex, limit=50))
    assert listed[-2:] == [str(sale), str(buy)]


async def test_an_archived_accounts_entries_still_show(
    app: FastAPI, logged_in: httpx.AsyncClient, family: Family
) -> None:
    async with _committed(app) as s:
        account = await s.get(Account, family.alex_account.id)
        assert account is not None
        account.archived_at = datetime(2026, 10, 20, tzinfo=UTC)
    listed = _ids(await _recent(logged_in, owner=family.alex, limit=50))
    assert str(family.ids["alex_account"]) in listed


async def test_an_owner_outside_the_household_is_not_found_and_a_bad_cursor_refused(
    logged_in: httpx.AsyncClient, family: Family
) -> None:
    r = await logged_in.get(RECENT, params={"owner": str(uuid.uuid4())})
    assert r.status_code == 404, r.text
    for bad in ("nonsense", "x" * 201, "MjAyNi0xMC0wMQ"):
        r = await logged_in.get(RECENT, params={"before": bad})
        assert r.status_code in (400, 422), (bad, r.text)


async def test_needs_a_session(client: httpx.AsyncClient) -> None:
    assert (await client.get(RECENT)).status_code == 401


async def _instrument_committed(app: FastAPI, family: Family, symbol: str) -> Instrument:
    async with _committed(app) as s:
        account = await s.get(Account, family.alex_account.id)
        assert account is not None
        household = await s.get(Household, account.household_id)
        assert household is not None
        return await _instrument(s, household, symbol)
