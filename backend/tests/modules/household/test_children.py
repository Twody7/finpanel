"""Children: the list, the switch, the names, and what each one owns."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments.models import (
    Holding,
    Instrument,
    LedgerEntry,
    ValuationSnapshot,
)
from finpanel.modules.jobs.models import JobRun

BASE = "/api/v1/household/children"
OLD_PAGES = ["home", "expenses", "plan", "investments", "networth", "utilities", "trackers"]
ACTOR = uuid.uuid4()


@asynccontextmanager
async def _committed(app: FastAPI) -> AsyncIterator[AsyncSession]:
    async with app.state.session_factory() as s:
        yield s
        await s.commit()


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


async def _pages(client: httpx.AsyncClient) -> list[str]:
    schema = (await client.get("/api/v1/settings/schema")).json()
    (pages,) = [s["value"] for s in schema if s["key"] == "navigation.enabled_pages"]
    return list(pages)


async def _switch(client: httpx.AsyncClient, enabled: bool) -> httpx.Response:
    return await client.put(
        f"{BASE}/enabled", json={"enabled": enabled}, headers=await _csrf(client)
    )


async def _add(client: httpx.AsyncClient, name: str) -> httpx.Response:
    return await client.post(BASE, json={"name": name}, headers=await _csrf(client))


async def _instrument(s: AsyncSession, household: Household, symbol: str) -> Instrument:
    instrument = Instrument(
        household_id=household.id,
        kind="etf",
        name=f"Example {symbol}",
        symbol=symbol,
        exchange="AMS",
        currency="EUR",
        yahoo_symbol=f"{symbol}.AS",
    )
    s.add(instrument)
    await s.flush()
    return instrument


async def _entry(
    s: AsyncSession,
    account: Account,
    instrument: Instrument,
    units: str,
    owner: uuid.UUID | None,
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
            owner_child_id=owner,
            day=date(2026, 9, 1),
            type="buy" if Decimal(units) > 0 else "sell",
            units=Decimal(units),
            source="manual",
        )
    )
    await s.flush()


async def _manual(s: AsyncSession, household: Household, name: str) -> Account:
    return await banking.create_manual_account(
        s,
        household_id=household.id,
        actor_id=ACTOR,
        display_name=name,
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("100.0000"),
    )


@dataclass
class Owning:
    child: uuid.UUID
    broker: Account
    childs_account: Account


@pytest.fixture
async def child_with_units(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> Owning:
    """Children switched on, and Alex holding units of two listings at the household's broker
    (a third bought and sold again: nothing left), plus an account in their name."""
    assert (await _switch(logged_in, True)).status_code == 200
    child_id = uuid.UUID((await _add(logged_in, "Alex")).json()["id"])
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        mine = await _manual(s, household, "Alex savings")
        mine.owner_child_id = child_id
        etf = await _instrument(s, household, "AAA")
        other = await _instrument(s, household, "BBB")
        gone = await _instrument(s, household, "CCC")
        await _entry(s, broker, etf, "2", child_id)
        await _entry(s, broker, other, "1", child_id)
        await _entry(s, broker, gone, "1", child_id)
        await _entry(s, broker, gone, "-1", child_id)
        await _entry(s, broker, etf, "5", None)
        await _entry(s, mine, etf, "3", None)
    return Owning(child_id, broker, mine)


# The switch


async def test_children_are_off_and_empty_at_first(logged_in: httpx.AsyncClient) -> None:
    assert (await logged_in.get(BASE)).json() == {"enabled": False, "children": []}
    assert await _pages(logged_in) == OLD_PAGES


async def test_switching_on_enables_the_children_page_only(logged_in: httpx.AsyncClient) -> None:
    h = await _csrf(logged_in)
    # A page the household switched off stays off.
    r = await logged_in.put(
        "/api/v1/settings/navigation.enabled_pages",
        json={"value": ["home", "investments"]},
        headers=h,
    )
    assert r.status_code == 200, r.text
    r = await _switch(logged_in, True)
    assert r.status_code == 200, r.text
    assert r.json() == {"enabled": True, "children": []}
    assert await _pages(logged_in) == ["home", "investments", "children"]
    # Again: no second entry.
    await _switch(logged_in, True)
    assert await _pages(logged_in) == ["home", "investments", "children"]

    r = await _switch(logged_in, False)
    assert (r.status_code, r.json()["enabled"]) == (200, False)
    assert await _pages(logged_in) == ["home", "investments"]


async def test_switching_off_is_refused_while_a_child_owns_something(
    logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    r = await _switch(logged_in, False)
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "Move or remove what Alex holds first: 2 holdings, 1 account."
    assert "children" in await _pages(logged_in)
    assert (await logged_in.get(BASE)).json()["enabled"] is True


async def test_the_generic_settings_route_cannot_switch_children_off_either(
    logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    """Ruling 55: the switch's refusal can't be stepped around through PUT or DELETE
    /settings: dropping the page gets the same refusal."""
    h = await _csrf(logged_in)
    path = "/api/v1/settings/navigation.enabled_pages"
    refusal = "Move or remove what Alex holds first: 2 holdings, 1 account."
    r = await logged_in.put(path, json={"value": OLD_PAGES}, headers=h)
    assert (r.status_code, r.json()["detail"]) == (409, refusal)
    r = await logged_in.delete(path, headers=h)
    assert (r.status_code, r.json()["detail"]) == (409, refusal)
    assert "children" in await _pages(logged_in)
    # Other pages still change there, children kept.
    r = await logged_in.put(path, json={"value": ["home", "children"]}, headers=h)
    assert r.status_code == 200, r.text
    assert await _pages(logged_in) == ["home", "children"]


async def test_the_generic_settings_route_drops_children_once_nothing_is_owned(
    logged_in: httpx.AsyncClient,
) -> None:
    await _switch(logged_in, True)
    await _add(logged_in, "Alex")
    r = await logged_in.put(
        "/api/v1/settings/navigation.enabled_pages",
        json={"value": OLD_PAGES},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text
    assert (await logged_in.get(BASE)).json()["enabled"] is False


async def test_the_refusal_names_each_child_who_owns_something(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, child_with_units: Owning
) -> None:
    sam = uuid.UUID((await _add(logged_in, "Sam")).json()["id"])
    await _add(logged_in, "Kim")
    async with _committed(app) as s:
        etf = (await s.execute(select(Instrument).where(Instrument.symbol == "AAA"))).scalar_one()
        broker = await s.get(Account, child_with_units.broker.id)
        assert broker is not None
        await _entry(s, broker, etf, "1", sam)
    r = await _switch(logged_in, False)
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "Move or remove what they hold first: Alex 2 holdings, 1 account · Sam 1 holding.",
    )


# The list and the names


async def test_children_are_listed_with_what_they_own(
    logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    sam = (await _add(logged_in, "  Sam ")).json()
    assert sam["name"] == "Sam"
    body = (await logged_in.get(BASE)).json()
    assert body == {
        "enabled": True,
        "children": [
            {"id": str(child_with_units.child), "name": "Alex", "holdings": 2, "accounts": 1},
            {"id": sam["id"], "name": "Sam", "holdings": 0, "accounts": 0},
        ],
    }


async def test_a_name_is_kept_once_whatever_its_case(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    await _switch(logged_in, True)
    alex = (await _add(logged_in, "Alex")).json()
    r = await _add(logged_in, "alex")
    assert (r.status_code, r.json()["detail"]) == (409, "There's already a child called alex")
    assert (await _add(logged_in, "   ")).status_code == 422
    assert (await _add(logged_in, "x" * 61)).status_code == 422

    h = await _csrf(logged_in)
    r = await logged_in.patch(f"{BASE}/{alex['id']}", json={"name": "Alexandra"}, headers=h)
    assert (r.status_code, r.json()["name"]) == (200, "Alexandra")
    await _add(logged_in, "Sam")
    r = await logged_in.patch(f"{BASE}/{alex['id']}", json={"name": "SAM"}, headers=h)
    assert r.status_code == 409
    r = await logged_in.patch(f"{BASE}/{uuid.uuid4()}", json={"name": "Kim"}, headers=h)
    assert r.status_code == 404
    async with app.state.session_factory() as s:
        actions = (await s.execute(select(AuditLog.action))).scalars().all()
    assert {"household.child_added", "household.child_renamed"} <= set(actions)


async def test_children_need_a_session_and_csrf(
    client: httpx.AsyncClient, logged_in: httpx.AsyncClient
) -> None:
    # No CSRF header.
    assert (await logged_in.post(BASE, json={"name": "Alex"})).status_code == 403
    assert (await logged_in.put(f"{BASE}/enabled", json={"enabled": True})).status_code == 403
    assert (await logged_in.patch(f"{BASE}/{uuid.uuid4()}", json={"name": "A"})).status_code == 403
    assert (await logged_in.delete(f"{BASE}/{uuid.uuid4()}")).status_code == 403
    # No session.
    logged_in.cookies.clear()
    assert (await logged_in.get(BASE)).status_code == 401


# Removing a child


async def test_removing_a_child_reports_what_moved_back(
    app: FastAPI, logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    r = await logged_in.delete(f"{BASE}/{child_with_units.child}", headers=await _csrf(logged_in))
    assert r.status_code == 200, r.text
    assert r.json() == {"moved": {"holdings": 2, "accounts": 1}}
    assert (await logged_in.get(BASE)).json()["children"] == []
    async with app.state.session_factory() as s:
        account = await s.get(Account, child_with_units.childs_account.id)
        assert account is not None and account.owner_child_id is None
        owners = (await s.execute(select(LedgerEntry.owner_child_id))).scalars().all()
        assert set(owners) == {None}
        assert await s.get(HouseholdChild, child_with_units.child) is None
    # Nothing holds the switch on any more.
    assert (await _switch(logged_in, False)).status_code == 200
    r = await logged_in.delete(f"{BASE}/{uuid.uuid4()}", headers=await _csrf(logged_in))
    assert r.status_code == 404


# Accounts in a child's name


async def test_giving_an_account_to_a_child_takes_it_out_of_the_household_overview(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    await _switch(logged_in, True)
    child = (await _add(logged_in, "Alex")).json()["id"]
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "AAA")
        await _entry(s, broker, etf, "2", None)
    h = await _csrf(logged_in)

    def _held(overview: dict[str, object]) -> list[str]:
        groups = overview["groups"]
        assert isinstance(groups, list)
        return [line["instrument"]["symbol"] for g in groups for line in g["lines"]]

    assert _held((await logged_in.get("/api/v1/investments/overview")).json()) == ["AAA"]

    r = await logged_in.patch(
        f"/api/v1/accounts/{broker.id}", json={"owner_child_id": child}, headers=h
    )
    assert r.status_code == 200, r.text
    assert r.json()["owner_child_id"] == child
    assert _held((await logged_in.get("/api/v1/investments/overview")).json()) == []
    theirs = (await logged_in.get("/api/v1/investments/overview", params={"owner": child})).json()
    assert _held(theirs) == ["AAA"]
    assert [a["account_id"] for a in theirs["owned_accounts"]] == [str(broker.id)]
    listed = (await logged_in.get("/api/v1/accounts")).json()
    assert [a["owner_child_id"] for a in listed] == [child]
    assert (await logged_in.get(BASE)).json()["children"][0]["accounts"] == 1

    # Another field alone leaves the owner as it is; null gives it back to the household.
    r = await logged_in.patch(
        f"/api/v1/accounts/{broker.id}", json={"display_name": "Renamed"}, headers=h
    )
    assert r.json()["owner_child_id"] == child
    r = await logged_in.patch(
        f"/api/v1/accounts/{broker.id}", json={"owner_child_id": None}, headers=h
    )
    assert (r.status_code, r.json()["owner_child_id"]) == (200, None)
    assert _held((await logged_in.get("/api/v1/investments/overview")).json()) == ["AAA"]


async def test_an_account_goes_only_to_a_child_of_the_household_while_children_are_on(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        child = HouseholdChild(household_id=household.id, name="Alex")
        s.add(child)
        await s.flush()
        child_id = str(child.id)
    h = await _csrf(logged_in)
    path = f"/api/v1/accounts/{broker.id}"
    r = await logged_in.patch(path, json={"owner_child_id": child_id}, headers=h)
    assert r.status_code == 409, r.text
    await _switch(logged_in, True)
    r = await logged_in.patch(path, json={"owner_child_id": str(uuid.uuid4())}, headers=h)
    assert r.status_code == 404, r.text
    r = await logged_in.patch(path, json={"owner_child_id": child_id}, headers=h)
    assert r.status_code == 200, r.text


async def test_an_account_holding_another_childs_units_is_not_given_to_a_child(
    logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    sam = (await _add(logged_in, "Sam")).json()["id"]
    r = await logged_in.patch(
        f"/api/v1/accounts/{child_with_units.broker.id}",
        json={"owner_child_id": sam},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"] == "Alex has units here: it can belong only to Alex or the household."
    # Alex's own units are no obstacle to the account becoming Alex's.
    r = await logged_in.patch(
        f"/api/v1/accounts/{child_with_units.broker.id}",
        json={"owner_child_id": str(child_with_units.child)},
        headers=await _csrf(logged_in),
    )
    assert r.status_code == 200, r.text


# A buy split through the API


async def test_a_split_buy_goes_through_the_api_only_while_children_are_on(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "AAA")
        child = HouseholdChild(household_id=household.id, name="Alex")
        s.add(child)
        await s.flush()
        child_id = str(child.id)
    body = {
        "type": "buy",
        "instrument_id": str(etf.id),
        "account_id": str(broker.id),
        "day": "2026-09-02",
        "units": "3",
        "children": [{"child_id": child_id, "units": "1"}],
    }
    h = await _csrf(logged_in)
    for path in ("/api/v1/investments/entries/preview", "/api/v1/investments/entries"):
        r = await logged_in.post(path, json=body, headers=h)
        assert r.status_code == 409, r.text
    await _switch(logged_in, True)
    r = await logged_in.post("/api/v1/investments/entries/preview", json=body, headers=h)
    assert (r.status_code, r.json()["units_after"]) == (200, "2")
    r = await logged_in.post("/api/v1/investments/entries", json=body, headers=h)
    assert r.status_code == 200, r.text
    assert [(e["owner_child_id"], e["units"]) for e in r.json()["entries"]] == [
        (None, "2.0000000000"),
        (child_id, "1.0000000000"),
    ]
    assert (await logged_in.get(BASE)).json()["children"][0]["holdings"] == 1


async def test_undo_takes_back_a_split_buy_in_one_call(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    await _switch(logged_in, True)
    child_id = (await _add(logged_in, "Alex")).json()["id"]
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "AAA")
    body = {
        "type": "buy",
        "instrument_id": str(etf.id),
        "account_id": str(broker.id),
        "day": "2026-09-02",
        "units": "3",
        "price": "10",
        "fees": "1",
        "children": [{"child_id": child_id, "units": "1"}],
    }
    h = await _csrf(logged_in)
    saved = (await logged_in.post("/api/v1/investments/entries", json=body, headers=h)).json()
    assert saved["cash"] == {"account_id": str(broker.id), "before": "100.0000", "after": "69.0000"}
    ids = [e["id"] for e in saved["entries"]]
    r = await logged_in.post("/api/v1/investments/entries/undo", json={"entry_ids": ids}, headers=h)
    assert r.status_code == 200, r.text
    assert [d["id"] for d in r.json()] == ids
    async with app.state.session_factory() as s:
        assert (await s.execute(select(LedgerEntry.id))).first() is None
        assert await banking.manual_balance(s, broker.id) == Decimal("100.0000")
    assert (
        await logged_in.post("/api/v1/investments/entries/undo", json={"entry_ids": []}, headers=h)
    ).status_code == 422


# Fix round 1


async def _queued(app: FastAPI) -> list[dict[str, object]]:
    async with app.state.session_factory() as s:
        rows = await s.execute(
            select(JobRun.payload).where(
                JobRun.job_name == "investments.snapshot", JobRun.status == "queued"
            )
        )
        return [dict(p) for p in rows.scalars()]


async def test_a_childs_restore_is_refused_once_children_are_off(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    await _switch(logged_in, True)
    child = (await _add(logged_in, "Alex")).json()["id"]
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "AAA")
    h = await _csrf(logged_in)
    body = {
        "type": "buy",
        "instrument_id": str(etf.id),
        "account_id": str(broker.id),
        "day": "2026-09-02",
        "units": "1",
        "owner_child_id": child,
    }
    (entry,) = (await logged_in.post("/api/v1/investments/entries", json=body, headers=h)).json()[
        "entries"
    ]
    r = await logged_in.delete(
        f"/api/v1/investments/entries/{entry['id']}", params={"owner": child}, headers=h
    )
    deleted = r.json()
    assert (await _switch(logged_in, False)).status_code == 200
    r = await logged_in.post(
        "/api/v1/investments/entries/restore", json=deleted, params={"owner": child}, headers=h
    )
    assert (r.status_code, r.json()["detail"]) == (
        409,
        "Turn children's savings on first, in Admin",
    )


async def test_a_previous_childs_entries_never_show_for_the_accounts_new_owner(
    app: FastAPI, logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    family = child_with_units
    sam = (await _add(logged_in, "Sam")).json()["id"]
    h = await _csrf(logged_in)
    async with _committed(app) as s:
        etf = (await s.execute(select(Instrument).where(Instrument.symbol == "AAA"))).scalar_one()
        broker = await s.get(Account, family.broker.id)
        assert broker is not None
        # Alex's 2 AAA go; their CCC already nets to nothing.
        await _entry(s, broker, etf, "-2", family.child)
        bbb = (await s.execute(select(Instrument).where(Instrument.symbol == "BBB"))).scalar_one()
        await _entry(s, broker, bbb, "-1", family.child)
        alex_ids = [
            str(i)
            for i in (
                await s.execute(
                    select(LedgerEntry.id).where(LedgerEntry.owner_child_id == family.child)
                )
            ).scalars()
        ]
    r = await logged_in.patch(
        f"/api/v1/accounts/{family.broker.id}", json={"owner_child_id": sam}, headers=h
    )
    assert r.status_code == 200, r.text
    listed = (
        await logged_in.get(
            f"/api/v1/investments/instruments/{etf.id}/entries", params={"owner": sam}
        )
    ).json()
    assert [e["owner_child_id"] for e in listed] == [None]
    overview = (await logged_in.get("/api/v1/investments/overview", params={"owner": sam})).json()
    units = {
        line["instrument"]["symbol"]: line["units"]
        for g in overview["groups"]
        for line in g["lines"]
    }
    assert units == {"AAA": "5.0000000000"}
    for entry_id in alex_ids:
        r = await logged_in.delete(
            f"/api/v1/investments/entries/{entry_id}", params={"owner": sam}, headers=h
        )
        assert r.status_code == 404, entry_id


async def _buy(
    client: httpx.AsyncClient, broker: Account, etf: Instrument, **over: object
) -> list[str]:
    body = {
        "type": "buy",
        "instrument_id": str(etf.id),
        "account_id": str(broker.id),
        "day": "2026-09-02",
        "units": "3",
        "price": "10",
        **over,
    }
    r = await client.post("/api/v1/investments/entries", json=body, headers=await _csrf(client))
    assert r.status_code == 200, r.text
    return [e["id"] for e in r.json()["entries"]]


async def test_undo_takes_back_only_a_whole_save(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    await _switch(logged_in, True)
    child = (await _add(logged_in, "Alex")).json()["id"]
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "AAA")
    split = await _buy(logged_in, broker, etf, children=[{"child_id": child, "units": "1"}])
    other = await _buy(logged_in, broker, etf)
    h = await _csrf(logged_in)
    path = "/api/v1/investments/entries/undo"
    # Part of a save, or two saves, are refused.
    for ids in ([split[1]], [*split, *other]):
        r = await logged_in.post(path, json={"entry_ids": ids}, headers=h)
        assert (r.status_code, r.json()["detail"]) == (
            409,
            "These entries weren't recorded together",
        ), ids
    assert (await logged_in.post(path, json={"entry_ids": other}, headers=h)).status_code == 200
    assert (await logged_in.post(path, json={"entry_ids": split}, headers=h)).status_code == 200
    # No CSRF header: refused.
    assert (await logged_in.post(path, json={"entry_ids": split})).status_code == 403


async def test_giving_an_account_away_queues_a_recompute_that_never_refreezes(
    app: FastAPI, logged_in: httpx.AsyncClient, child_with_units: Owning
) -> None:
    h = await _csrf(logged_in)
    r = await logged_in.patch(
        f"/api/v1/accounts/{child_with_units.broker.id}",
        json={"owner_child_id": str(child_with_units.child)},
        headers=h,
    )
    assert r.status_code == 200, r.text
    assert await _queued(app) == [{"from": "2026-09-01", "refreeze": False}]


async def test_removing_a_child_recomputes_and_drops_their_snapshots(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household, child_with_units: Owning
) -> None:
    async with _committed(app) as s:
        s.add(
            ValuationSnapshot(
                household_id=household.id,
                owner_child_id=child_with_units.child,
                day=date(2026, 9, 30),
                value=Decimal("10"),
                currency="EUR",
                added=Decimal("0"),
                by_kind={},
                missing=0,
            )
        )
    r = await logged_in.delete(f"{BASE}/{child_with_units.child}", headers=await _csrf(logged_in))
    assert r.status_code == 200, r.text
    assert await _queued(app) == [{"from": "2026-09-01", "refreeze": False}]
    async with app.state.session_factory() as s:
        assert (await s.execute(select(ValuationSnapshot))).first() is None


async def test_an_account_goes_back_to_the_household_while_children_are_off(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    async with _committed(app) as s:
        child = HouseholdChild(household_id=household.id, name="Alex")
        s.add(child)
        await s.flush()
        broker = await _manual(s, household, "Test broker")
        broker.owner_child_id = child.id
    r = await logged_in.patch(
        f"/api/v1/accounts/{broker.id}",
        json={"owner_child_id": None},
        headers=await _csrf(logged_in),
    )
    assert (r.status_code, r.json()["owner_child_id"]) == (200, None)


async def test_switching_off_when_already_off_is_a_no_op(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    async with _committed(app) as s:
        child = HouseholdChild(household_id=household.id, name="Alex")
        s.add(child)
        await s.flush()
        broker = await _manual(s, household, "Test broker")
        broker.owner_child_id = child.id
    r = await _switch(logged_in, False)
    assert (r.status_code, r.json()["enabled"]) == (200, False)


async def test_the_settings_route_audits_the_switch_as_the_switch_does(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    h = await _csrf(logged_in)
    path = "/api/v1/settings/navigation.enabled_pages"
    assert (
        await logged_in.put(path, json={"value": [*OLD_PAGES, "children"]}, headers=h)
    ).status_code == 200
    assert (await logged_in.put(path, json={"value": OLD_PAGES}, headers=h)).status_code == 200
    async with app.state.session_factory() as s:
        actions = (
            (await s.execute(select(AuditLog.action).order_by(AuditLog.created_at))).scalars().all()
        )
    assert [a for a in actions if a.startswith("household.children")] == [
        "household.children_enabled",
        "household.children_disabled",
    ]


async def test_the_switch_off_waits_for_a_child_being_given_something(
    app: FastAPI, household: Household
) -> None:
    """One lock per household serialises the switch-off with an owner change or a child's
    entry: the switch counts only once they have committed."""
    from sqlalchemy import text
    from sqlalchemy.exc import DBAPIError

    from finpanel.modules.household import service as household_service
    from finpanel.modules.settings.service import SettingsService

    factory = app.state.session_factory
    async with factory() as holder, factory() as waiter:
        await household_service.lock_children(holder, household.id)
        await waiter.execute(text("set local lock_timeout = '200ms'"))
        with pytest.raises(DBAPIError):
            await household_service.refuse_children_off(waiter, household.id)
        await waiter.rollback()
        await waiter.execute(text("set local lock_timeout = '200ms'"))
        settings = SettingsService(waiter, app.state.data_keys)
        with pytest.raises(DBAPIError):
            await household_service.children_on(waiter, settings, household.id, locking=True)
        await waiter.rollback()
        await holder.rollback()


async def test_child_units_above_the_buy_are_refused_by_the_api(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    await _switch(logged_in, True)
    child = (await _add(logged_in, "Alex")).json()["id"]
    async with _committed(app) as s:
        broker = await _manual(s, household, "Test broker")
        etf = await _instrument(s, household, "AAA")
    body = {
        "type": "buy",
        "instrument_id": str(etf.id),
        "account_id": str(broker.id),
        "day": "2026-09-02",
        "units": "3",
        "children": [{"child_id": child, "units": "4"}],
    }
    r = await logged_in.post(
        "/api/v1/investments/entries", json=body, headers=await _csrf(logged_in)
    )
    assert r.status_code == 422, r.text
    async with app.state.session_factory() as s:
        assert (await s.execute(select(LedgerEntry.id))).first() is None
