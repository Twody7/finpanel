"""Who may take which category: a tracker's own account takes only its tracker's categories,
and rules skip what doesn't fit. Invented data: "Pottery stall" (both) and "Cabin build" (out)."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date

import httpx
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account
from finpanel.modules.categories.models import Category
from finpanel.modules.expenses import rules
from finpanel.modules.expenses.schemas import RuleIn
from finpanel.modules.household.models import Household
from finpanel.modules.trackers import descriptors
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf

BASE = "/api/v1/transactions"
OWN_MESSAGE = "This account belongs to a tracker: use one of its categories"


@dataclass
class World:
    everyday: uuid.UUID
    pottery: uuid.UUID
    stall: uuid.UUID
    cabin: uuid.UUID
    groceries: uuid.UUID
    sales: uuid.UUID
    timber: uuid.UUID


async def _tracker_category(
    db: AsyncSession, household: Household, tracker: Tracker, name: str, kind: str
) -> uuid.UUID:
    c = Category(household_id=household.id, name=name, emoji="x", kind=kind, tracker_id=tracker.id)
    db.add(c)
    await db.flush()
    return c.id


async def _world(db: AsyncSession, household: Household) -> World:
    descriptors.register()
    everyday = await bank_account(household, db, name="Everyday", uid="u-everyday")
    pottery = await bank_account(household, db, name="Pottery account", uid="u-pottery")
    groceries = await category(db, household, "Groceries")
    stall = Tracker(household_id=household.id, name="Pottery stall", kind="both")
    cabin = Tracker(household_id=household.id, name="Cabin build", kind="out", sort_order=1)
    db.add_all([stall, cabin])
    await db.flush()
    sales = await _tracker_category(db, household, stall, "Sales", "income")
    timber = await _tracker_category(db, household, cabin, "Timber", "expense")
    pottery.tracker_id = stall.id
    pottery.in_expenses = False
    await db.flush()
    return World(everyday.id, pottery.id, stall.id, cabin.id, groceries, sales, timber)


async def _world_committed(app: FastAPI, household: Household) -> World:
    async with committed(app) as s:
        return await _world(s, household)


async def _put(
    client: httpx.AsyncClient, tx_id: uuid.UUID, category_id: uuid.UUID
) -> httpx.Response:
    h = await csrf(client)
    return await client.put(
        f"{BASE}/{tx_id}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(category_id)}},
    )


async def _row(app: FastAPI, household: Household, account: uuid.UUID, amount: str) -> uuid.UUID:
    async with committed(app) as s:
        acc = await s.get(Account, account)
        assert acc is not None
        return (await add_tx(s, acc, amount, date(2026, 9, 3))).id


async def test_household_category_on_own_account_409(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    w = await _world_committed(app, household)
    row = await _row(app, household, w.pottery, "-10.00")
    r = await _put(logged_in, row, w.groceries)
    assert r.status_code == 409
    assert OWN_MESSAGE in r.text


async def test_other_trackers_category_on_own_account_409(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    w = await _world_committed(app, household)
    row = await _row(app, household, w.pottery, "-10.00")
    assert (await _put(logged_in, row, w.timber)).status_code == 409
    assert (await _put(logged_in, row, w.sales)).status_code == 200


async def test_tracker_category_on_shared_account_ok(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    w = await _world_committed(app, household)
    row = await _row(app, household, w.everyday, "-10.00")
    r = await _put(logged_in, row, w.timber)
    assert r.status_code == 200
    got = (await logged_in.get(BASE, params={"view": "all"})).json()
    item = next(i for i in got["items"] if i["id"] == str(row))
    assert item["tracker_id"] == str(w.cabin)


async def test_rule_into_household_category_skips_own_account(
    household: Household, db: AsyncSession
) -> None:
    w = await _world(db, household)
    pottery = await db.get(Account, w.pottery)
    everyday = await db.get(Account, w.everyday)
    assert pottery and everyday
    own = await add_tx(db, pottery, "-4.00", date(2026, 9, 2), counterparty="Corner Grocer")
    shared = await add_tx(db, everyday, "-4.00", date(2026, 9, 2), counterparty="Corner Grocer")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="corner grocer", action="categorise", category_ids=[w.groceries]),
    )
    await db.refresh(own)
    await db.refresh(shared)
    assert own.classification is None
    assert shared.classification == "categorised"


async def test_rule_into_tracker_category_applies_on_own_account(
    household: Household, db: AsyncSession
) -> None:
    w = await _world(db, household)
    pottery = await db.get(Account, w.pottery)
    everyday = await db.get(Account, w.everyday)
    assert pottery and everyday
    own = await add_tx(db, pottery, "40.00", date(2026, 9, 2), counterparty="Market Stand")
    shared = await add_tx(db, everyday, "40.00", date(2026, 9, 2), counterparty="Market Stand")
    await rules.create_rule(
        db,
        household.id,
        household.id,
        RuleIn(pattern="market stand", action="categorise", category_ids=[w.sales]),
    )
    await db.refresh(own)
    await db.refresh(shared)
    assert (own.classification, own.category_id) == ("categorised", w.sales)
    assert (shared.classification, shared.category_id) == ("categorised", w.sales)


async def test_transfer_rule_applies_on_own_account(household: Household, db: AsyncSession) -> None:
    w = await _world(db, household)
    pottery = await db.get(Account, w.pottery)
    assert pottery
    own = await add_tx(db, pottery, "-9.00", date(2026, 9, 2), counterparty="Moving Money")
    await rules.create_rule(
        db, household.id, household.id, RuleIn(pattern="moving money", action="transfer")
    )
    await db.refresh(own)
    assert own.classification == "transfer"


async def test_manual_add_from_tracker_needs_category_off_own_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    w = await _world_committed(app, household)
    h = await csrf(logged_in)

    def entry(account: uuid.UUID, **over: object) -> dict[str, object]:
        return {
            "account_id": str(account),
            "effective_date": date.today().isoformat(),
            "amount": "-3.50",
            "description": "Clay",
            "tracker_id": str(w.stall),
            **over,
        }

    # Another tracker's own account.
    other = await logged_in.post(
        BASE, headers=h, json=entry(w.pottery, tracker_id=str(w.cabin), category_id=str(w.timber))
    )
    assert other.status_code == 409
    assert OWN_MESSAGE in other.text
    # A shared account needs one of the tracker's categories.
    none = await logged_in.post(BASE, headers=h, json=entry(w.everyday))
    assert none.status_code == 409
    assert "Choose one of the tracker's categories" in none.text
    wrong = await logged_in.post(BASE, headers=h, json=entry(w.everyday, category_id=str(w.timber)))
    assert wrong.status_code == 409
    assert "Choose one of the tracker's categories" in wrong.text
    ok = await logged_in.post(BASE, headers=h, json=entry(w.everyday, category_id=str(w.sales)))
    assert ok.status_code == 201
    assert ok.json()["tracker_id"] == str(w.stall)
    # The tracker's own account needs no category.
    own = await logged_in.post(BASE, headers=h, json=entry(w.pottery))
    assert own.status_code == 201
    assert own.json()["tracker_id"] == str(w.stall)
    # Without a tracker, a household category is still refused on the own account.
    plain = await logged_in.post(
        BASE,
        headers=h,
        json=entry(w.pottery, tracker_id=None, category_id=str(w.groceries)),
    )
    assert plain.status_code == 409


async def test_transaction_out_tracker_id(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    w = await _world_committed(app, household)
    plain = await _row(app, household, w.everyday, "-1.00")
    cat = await _row(app, household, w.everyday, "-3.00")
    assert (await _put(logged_in, cat, w.timber)).status_code == 200
    got = (await logged_in.get(BASE, params={"view": "all"})).json()["items"]
    by_id = {i["id"]: i["tracker_id"] for i in got}
    assert by_id[str(plain)] is None
    # An own account's entries are not in household Expenses' list; the tracker's own add shows it.
    h = await csrf(logged_in)
    own = await logged_in.post(
        BASE,
        headers=h,
        json={
            "account_id": str(w.pottery),
            "effective_date": date.today().isoformat(),
            "amount": "-2.00",
            "description": "Glaze",
        },
    )
    assert own.json()["tracker_id"] == str(w.stall)
    assert by_id[str(cat)] == str(w.cabin)
