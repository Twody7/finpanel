"""A tracker's own accounts: assign, preview, remove, and the guards around them."""

from __future__ import annotations

import uuid
from datetime import date

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.trackers.models import Tracker
from tests.modules.trackers.conftest import add_tx, cat, committed, make_page

API = "/api/v1"


async def _csrf(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get(f"{API}/auth/session")).json()["csrf_token"]}


async def _bare_tracker(app: FastAPI, household: Household) -> uuid.UUID:
    async with committed(app) as s:
        t = Tracker(household_id=household.id, name="Cabin build", kind="both")
        s.add(t)
        await s.flush()
        return t.id


async def _household_category(app: FastAPI, household: Household) -> uuid.UUID:
    async with committed(app) as s:
        c = Category(household_id=household.id, name="Groceries", emoji="x", kind="expense")
        s.add(c)
        await s.flush()
        return c.id


async def _free_account(app: FastAPI, household: Household, **fields: object) -> uuid.UUID:
    async with committed(app) as s:
        a = Account(
            household_id=household.id,
            kind=fields.pop("kind", "manual"),
            display_name=str(fields.pop("display_name", "Spare")),
            currency="EUR",
            **fields,
        )
        s.add(a)
        await s.flush()
        return a.id


async def test_assign_clears_household_categories(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    groceries = await _household_category(app, household)
    async with committed(app) as s:
        a = await s.get(Account, p.everyday)
        assert a is not None
        household_cat = await add_tx(s, a, "-9.00", date(2026, 3, 2), **cat(groceries))
        mine = await add_tx(s, a, "-4.00", date(2026, 3, 3), **cat(p.supplies))
        transfer = await add_tx(
            s, a, "-50.00", date(2026, 3, 4), classification="transfer", triage_source="manual"
        )
        ids = (household_cat.id, mine.id, transfer.id)
    h = await _csrf(logged_in)
    r = await logged_in.get(f"{API}/trackers/{p.tracker}/accounts/{p.everyday}/preview")
    assert r.status_code == 200 and r.json() == {"to_clear": 1}
    r = await logged_in.post(
        f"{API}/trackers/{p.tracker}/accounts", headers=h, json={"account_id": str(p.everyday)}
    )
    assert r.status_code == 200, r.text
    assert str(p.everyday) in r.json()["account_ids"]
    async with committed(app) as s:
        rows = {
            r_.id: r_
            for r_ in (
                await s.execute(select(BankTransaction).where(BankTransaction.id.in_(ids)))
            ).scalars()
        }
        assert rows[ids[0]].classification is None and rows[ids[0]].category_id is None
        assert rows[ids[1]].category_id == p.supplies
        assert rows[ids[2]].classification == "transfer"
        acct = await s.get(Account, p.everyday)
        assert acct is not None and acct.tracker_id == p.tracker and not acct.in_expenses
        events = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "tracker.account_added")))
            .scalars()
            .all()
        )
        assert [e.metadata_["account_id"] for e in events] == [str(p.everyday)]
    # The same account again is a no-op.
    again = await logged_in.post(
        f"{API}/trackers/{p.tracker}/accounts", headers=h, json={"account_id": str(p.everyday)}
    )
    assert again.status_code == 200


async def test_assign_refuses_ineligible(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    other = await _bare_tracker(app, household)
    async with committed(app) as s:
        child = HouseholdChild(household_id=household.id, name="Kid")
        s.add(child)
        await s.flush()
        child_id = child.id
    from datetime import UTC, datetime

    bad = {
        "wallet": await _free_account(app, household, manual_kind="crypto_wallet"),
        "broker": await _free_account(app, household, manual_kind="broker_cash"),
        "exchange_cash": await _free_account(app, household, manual_kind="exchange_cash"),
        "child": await _free_account(app, household, owner_child_id=child_id),
        "archived": await _free_account(app, household, archived_at=datetime.now(UTC)),
        "other_tracker": await _free_account(app, household, tracker_id=other),
        "exchange": await _free_account(app, household, kind="exchange"),
    }
    h = await _csrf(logged_in)
    for name, account_id in bad.items():
        r = await logged_in.post(
            f"{API}/trackers/{p.tracker}/accounts", headers=h, json={"account_id": str(account_id)}
        )
        assert r.status_code == 409, name
        pr = await logged_in.get(f"{API}/trackers/{p.tracker}/accounts/{account_id}/preview")
        assert pr.status_code == 409, name
    r = await logged_in.post(
        f"{API}/trackers/{p.tracker}/accounts", headers=h, json={"account_id": str(uuid.uuid4())}
    )
    assert r.status_code == 404


async def test_remove_shows_in_expenses_again(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        own = await s.get(Account, p.own)
        assert own is not None
        row = await add_tx(s, own, "-8.00", date(2026, 3, 3), **cat(p.supplies))
        row_id = row.id
    h = await _csrf(logged_in)
    r = await logged_in.delete(f"{API}/trackers/{p.tracker}/accounts/{p.own}", headers=h)
    assert r.status_code == 204
    async with committed(app) as s:
        acct = await s.get(Account, p.own)
        assert acct is not None and acct.tracker_id is None and acct.in_expenses
        kept = await s.get(BankTransaction, row_id)
        assert kept is not None and kept.category_id == p.supplies
        events = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "tracker.account_removed")))
            .scalars()
            .all()
        )
        assert [e.metadata_["account_id"] for e in events] == [str(p.own)]
    again = await logged_in.delete(f"{API}/trackers/{p.tracker}/accounts/{p.own}", headers=h)
    assert again.status_code == 404


async def test_remove_can_keep_hidden(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    h = await _csrf(logged_in)
    r = await logged_in.delete(
        f"{API}/trackers/{p.tracker}/accounts/{p.own}",
        headers=h,
        params={"show_in_expenses": "false"},
    )
    assert r.status_code == 204
    async with committed(app) as s:
        acct = await s.get(Account, p.own)
        assert acct is not None and acct.tracker_id is None and not acct.in_expenses


async def test_delete_tracker_frees_its_accounts(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    h = await _csrf(logged_in)
    r = await logged_in.delete(f"{API}/trackers/{p.tracker}", headers=h)
    assert r.status_code == 204, r.text
    async with committed(app) as s:
        acct = await s.get(Account, p.own)
        assert acct is not None and acct.tracker_id is None and acct.in_expenses
        assert await s.get(Tracker, p.tracker) is None


async def test_plan_role_cannot_show_tracker_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    h = await _csrf(logged_in)
    r = await logged_in.put(
        f"{API}/plan/settings/accounts/{p.own}", headers=h, json={"role": "everyday"}
    )
    assert r.status_code == 204, r.text
    async with committed(app) as s:
        acct = await s.get(Account, p.own)
        assert acct is not None and not acct.in_expenses
        await banking.set_in_expenses(s, acct, True)
        assert not acct.in_expenses


async def test_patch_in_expenses_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    h = await _csrf(logged_in)
    r = await logged_in.patch(f"{API}/accounts/{p.own}", headers=h, json={"in_expenses": True})
    assert r.status_code == 409
    assert "Admin → Trackers" in r.text
    r = await logged_in.patch(f"{API}/accounts/{p.own}", headers=h, json={"in_expenses": False})
    assert r.status_code == 200


async def test_account_out_tracker_id(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    listed = {a["id"]: a for a in (await logged_in.get(f"{API}/accounts")).json()}
    assert listed[str(p.own)]["tracker_id"] == str(p.tracker)
    assert listed[str(p.everyday)]["tracker_id"] is None


async def test_undo_cannot_put_a_household_category_on_a_tracker_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    groceries = await _household_category(app, household)
    async with committed(app) as s:
        own = await s.get(Account, p.own)
        assert own is not None
        row = await add_tx(s, own, "-9.00", date(2026, 3, 2))
        row_id = row.id
    h = await _csrf(logged_in)
    snap = {
        "id": str(row_id),
        "classification": "categorised",
        "category_id": str(groceries),
        "rule_id": None,
        "triage_source": "manual",
        "suggested_rule_id": None,
        "transfer_peer_id": None,
        "triaged_at": None,
        "counts_in_month": None,
        "counts_in_source": None,
    }
    r = await logged_in.post(
        f"{API}/transactions/triage/restore", headers=h, json={"previous": [snap]}
    )
    assert r.status_code == 409, r.text
    assert "belongs to a tracker" in r.text
    snap["category_id"] = str(p.supplies)
    r = await logged_in.post(
        f"{API}/transactions/triage/restore", headers=h, json={"previous": [snap]}
    )
    assert r.status_code == 204, r.text


async def test_own_account_cannot_move_to_a_child(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        child = HouseholdChild(household_id=household.id, name="Kid")
        s.add(child)
        await s.flush()
        child_id = child.id
    h = await _csrf(logged_in)
    r = await logged_in.put(f"{API}/household/children/enabled", headers=h, json={"enabled": True})
    assert r.status_code == 200, r.text
    r = await logged_in.patch(
        f"{API}/accounts/{p.own}", headers=h, json={"owner_child_id": str(child_id)}
    )
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "This account belongs to a tracker: remove it from the tracker first"
    )
    async with committed(app) as s:
        a = await s.get(Account, p.own)
        assert a is not None and a.owner_child_id is None and a.tracker_id == p.tracker
    # Any other account still moves.
    r = await logged_in.patch(
        f"{API}/accounts/{p.everyday}", headers=h, json={"owner_child_id": str(child_id)}
    )
    assert r.status_code == 200, r.text
