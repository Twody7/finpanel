"""An entry without a date always stays some tracker's: every write that would leave it in none
is refused, naming the entry and the way out."""

from __future__ import annotations

import uuid
from datetime import date

import httpx
from fastapi import FastAPI

from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.categories.models import Category
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import category, csrf
from tests.modules.trackers.conftest import Page, add_tx, committed, make_page

API = "/api/v1"
TX = f"{API}/transactions"


def one(description: str) -> str:
    return (
        f"“{description}” has no date, so it can only be in a tracker's category. "
        "Give it a date first, with Edit transaction in its ⋯ menu."
    )


BULK_ONE = (
    "1 of these entries has no date, so it can only be in a tracker's category. "
    "Give it a date first, or leave it out of the selection."
)


def bulk(n: int) -> str:
    return (
        f"{n} of these entries have no date, so they can only be in a tracker's category. "
        "Give them a date first, or leave them out of the selection."
    )


def no_month(description: str) -> str:
    return (
        f"“{description}” has no date, so it has no month to move. "
        "Give it a date first, with Edit transaction in its ⋯ menu."
    )


REMOVE_ONE = (
    "Pottery account holds 1 entry without a date that is in none of Pottery stall's "
    "categories. Removed, it would belong to no tracker: give it a date or one of its "
    "categories first. It's under No date on Pottery stall's page."
)


def remove(n: int) -> str:
    return (
        f"Pottery account holds {n} entries without a date that are in none of Pottery stall's "
        "categories. Removed, they would belong to no tracker: give each a date or one of its "
        "categories first. They're under No date on Pottery stall's page."
    )


DELETE_ONE = (
    "Pottery stall's accounts hold 1 entry without a date that is in none of its categories. "
    "Archive it instead, or give it a date first."
)


def delete(n: int) -> str:
    return (
        f"Pottery stall's accounts hold {n} entries without a date that are in none of its "
        "categories. Archive it instead, or give them a date first."
    )


async def _total_page(app: FastAPI, household: Household) -> tuple[Page, uuid.UUID]:
    """A "both" tracker followed by its total, plus a second expense category "Tools"."""
    p = await make_page(app, household)
    async with committed(app) as s:
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.follow_by = "total"
        tools = Category(
            household_id=household.id, name="Tools", emoji="x", kind="expense", tracker_id=t.id
        )
        s.add(tools)
        await s.flush()
        return p, tools.id


async def _dateless(
    c: httpx.AsyncClient,
    h: dict[str, str],
    account: uuid.UUID,
    category_id: uuid.UUID | None = None,
    description: str = "Kiln repair",
) -> str:
    body: dict[str, object] = {
        "account_id": str(account),
        "effective_date": None,
        "amount": "-25.00",
        "description": description,
    }
    if category_id is not None:
        body["category_id"] = str(category_id)
    r = await c.post(TX, headers=h, json=body)
    assert r.status_code == 201, r.text
    assert r.json()["date_known"] is False
    return str(r.json()["id"])


async def _row(app: FastAPI, id_: str) -> tuple[str | None, uuid.UUID | None]:
    async with committed(app) as s:
        t = await s.get(BankTransaction, uuid.UUID(id_))
        assert t is not None
        return t.classification, t.category_id


def _category(c: uuid.UUID) -> dict[str, object]:
    return {"outcome": {"kind": "category", "category_id": str(c)}}


async def test_shared_dateless_cannot_leave_its_tracker(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, tools = await _total_page(app, household)
    async with committed(app) as s:
        food = await category(s, household, "Food")
        everyday = await s.get(Account, p.everyday)
        assert everyday is not None
        dated = str((await add_tx(s, everyday, "-8.00", date(2026, 3, 5))).id)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.everyday, p.supplies)

    for body in (
        _category(food),
        {"outcome": {"kind": "transfer"}},
        {"outcome": {"kind": "excluded"}},
    ):
        r = await logged_in.put(f"{TX}/{kiln}/triage", headers=h, json=body)
        assert r.status_code == 409, body
        assert r.json()["detail"] == one("Kiln repair")
    r = await logged_in.delete(f"{TX}/{kiln}/triage", headers=h)
    assert r.status_code == 409 and r.json()["detail"] == one("Kiln repair")
    assert await _row(app, kiln) == ("categorised", p.supplies)

    # Another of a tracker's categories is fine.
    r = await logged_in.put(f"{TX}/{kiln}/triage", headers=h, json=_category(tools))
    assert r.status_code == 200, r.text
    assert await _row(app, kiln) == ("categorised", tools)

    # Bulk: nothing is written while any of the selection would be left in no tracker.
    r = await logged_in.post(
        f"{TX}/triage", headers=h, json={"ids": [kiln, dated], **_category(food)}
    )
    assert r.status_code == 409 and r.json()["detail"] == BULK_ONE
    glaze = await _dateless(logged_in, h, p.everyday, p.supplies, "Glaze")
    r = await logged_in.post(
        f"{TX}/triage",
        headers=h,
        json={"ids": [kiln, dated, glaze], "outcome": {"kind": "excluded"}},
    )
    assert r.status_code == 409 and r.json()["detail"] == bulk(2)
    assert await _row(app, dated) == (None, None)
    assert await _row(app, kiln) == ("categorised", tools)
    # A selection of one names the entry.
    r = await logged_in.post(f"{TX}/triage", headers=h, json={"ids": [glaze], **_category(food)})
    assert r.status_code == 409 and r.json()["detail"] == one("Glaze")
    # Into a tracker's category, the whole selection goes.
    r = await logged_in.post(
        f"{TX}/triage", headers=h, json={"ids": [kiln, dated, glaze], **_category(p.supplies)}
    )
    assert r.status_code == 200, r.text
    assert await _row(app, dated) == ("categorised", p.supplies)


async def test_own_account_dateless_can_be_anything(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.own)
    for body in (
        {"outcome": {"kind": "transfer"}},
        {"outcome": {"kind": "excluded"}},
        _category(p.supplies),
    ):
        r = await logged_in.put(f"{TX}/{kiln}/triage", headers=h, json=body)
        assert r.status_code == 200, (body, r.text)
    r = await logged_in.delete(f"{TX}/{kiln}/triage", headers=h)
    assert r.status_code == 200, r.text
    assert await _row(app, kiln) == (None, None)


def _snap(id_: str, category_id: uuid.UUID | None) -> dict[str, object]:
    return {
        "id": id_,
        "classification": "categorised" if category_id else None,
        "category_id": str(category_id) if category_id else None,
        "triage_source": "manual" if category_id else None,
        "rule_id": None,
        "suggested_rule_id": None,
        "transfer_peer_id": None,
    }


async def test_undo_cannot_orphan_dateless(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, tools = await _total_page(app, household)
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.everyday, p.supplies)
    own = await _dateless(logged_in, h, p.own, description="Wheel")
    url = f"{TX}/triage/restore"

    for snap in (_snap(kiln, food), _snap(kiln, None)):
        r = await logged_in.post(url, headers=h, json={"previous": [snap]})
        assert r.status_code == 409 and r.json()["detail"] == one("Kiln repair")
    r = await logged_in.post(
        url, headers=h, json={"previous": [_snap(kiln, None), _snap(own, None)]}
    )
    assert r.status_code == 409 and r.json()["detail"] == BULK_ONE
    assert await _row(app, kiln) == ("categorised", p.supplies)

    # Back into one of the tracker's categories, and anything on its own account, is fine.
    r = await logged_in.post(
        url, headers=h, json={"previous": [_snap(kiln, tools), _snap(own, None)]}
    )
    assert r.status_code == 204, r.text
    assert await _row(app, kiln) == ("categorised", tools)


async def test_count_in_month_refused_for_dateless(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.everyday, p.supplies)
    month = date.today().replace(day=1).isoformat()[:7]
    for body in ({"month": month}, {"month": None}):
        r = await logged_in.put(f"{TX}/{kiln}/month", headers=h, json=body)
        assert r.status_code == 409, body
        assert r.json()["detail"] == no_month("Kiln repair")


async def test_removing_account_with_dateless_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.own)
    wheel = await _dateless(logged_in, h, p.own, description="Wheel")
    # One already in the tracker's category stays its tracker's wherever the account goes.
    await _dateless(logged_in, h, p.own, p.supplies, "Clay")
    remove_url = f"{API}/trackers/{p.tracker}/accounts/{p.own}"

    r = await logged_in.delete(remove_url, headers=h)
    assert r.status_code == 409 and r.json()["detail"] == remove(2)

    r = await logged_in.put(f"{TX}/{kiln}/triage", headers=h, json=_category(p.supplies))
    assert r.status_code == 200
    r = await logged_in.delete(remove_url, headers=h)
    assert r.status_code == 409 and r.json()["detail"] == REMOVE_ONE
    async with committed(app) as s:
        acct = await s.get(Account, p.own)
        assert acct is not None and acct.tracker_id == p.tracker

    r = await logged_in.patch(
        f"{TX}/{wheel}", headers=h, json={"effective_date": date.today().isoformat()}
    )
    assert r.status_code == 200, r.text
    r = await logged_in.delete(remove_url, headers=h)
    assert r.status_code == 204, r.text
    assert (await logged_in.get(f"{API}/trackers")).json()[0]["account_ids"] == []


async def test_deleting_tracker_with_dateless_refused(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.own)
    url = f"{API}/trackers/{p.tracker}"

    r = await logged_in.delete(url, headers=h)
    assert r.status_code == 409 and r.json()["detail"] == DELETE_ONE
    wheel = await _dateless(logged_in, h, p.own, description="Wheel")
    r = await logged_in.delete(url, headers=h)
    assert r.status_code == 409 and r.json()["detail"] == delete(2)
    async with committed(app) as s:
        acct = await s.get(Account, p.own)
        assert acct is not None and acct.tracker_id == p.tracker

    for id_ in (kiln, wheel):
        r = await logged_in.patch(
            f"{TX}/{id_}", headers=h, json={"effective_date": date.today().isoformat()}
        )
        assert r.status_code == 200, r.text
    r = await logged_in.delete(url, headers=h)
    assert r.status_code == 204, r.text


async def test_in_use_with_dateless_on_own_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    h = await csrf(logged_in)

    async def listed() -> dict[str, object]:
        (t,) = (await logged_in.get(f"{API}/trackers")).json()
        return dict(t)

    assert (await listed())["in_use"] is False
    kiln = await _dateless(logged_in, h, p.own)
    assert (await listed())["in_use"] is True
    # Excluded or a transfer, it is still in none of the tracker's categories.
    r = await logged_in.put(
        f"{TX}/{kiln}/triage", headers=h, json={"outcome": {"kind": "excluded"}}
    )
    assert r.status_code == 200
    assert (await listed())["in_use"] is True
    r = await logged_in.patch(
        f"{TX}/{kiln}", headers=h, json={"effective_date": date.today().isoformat()}
    )
    assert r.status_code == 200, r.text
    assert (await listed())["in_use"] is False


async def test_rule_never_leaves_dateless_in_no_tracker(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """A rule edit that would move an entry without a date into a household category leaves it
    where it is, as it leaves a manual choice."""
    p, _ = await _total_page(app, household)
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    r = await logged_in.post(
        f"{API}/rules",
        headers=h,
        json={"pattern": "kiln repair", "action": "categorise", "category_ids": [str(p.supplies)]},
    )
    assert r.status_code == 201, r.text
    rule = r.json()["rule"]["id"]
    kiln = await _dateless(logged_in, h, p.own)
    async with committed(app) as s:
        t = await s.get(BankTransaction, uuid.UUID(kiln))
        assert t is not None
        assert (t.category_id, t.triage_source, str(t.rule_id)) == (p.supplies, "rule", rule)
    # In the tracker's category, it may leave with the account.
    r = await logged_in.delete(f"{API}/trackers/{p.tracker}/accounts/{p.own}", headers=h)
    assert r.status_code == 204, r.text

    r = await logged_in.patch(
        f"{API}/rules/{rule}", headers=h, json={"category_ids": [str(food)], "apply": True}
    )
    assert r.status_code == 200, r.text
    assert await _row(app, kiln) == ("categorised", p.supplies)
    (listed,) = (await logged_in.get(f"{API}/trackers")).json()
    assert listed["undated"] == 1
    # Switched off, the rule would leave it unsorted: kept too.
    r = await logged_in.patch(f"{API}/rules/{rule}", headers=h, json={"enabled": False})
    assert r.status_code == 200, r.text
    assert await _row(app, kiln) == ("categorised", p.supplies)


async def test_dateless_cannot_settle_a_bill(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.everyday, p.supplies)
    r = await logged_in.post(
        f"{API}/rules/bills",
        headers=h,
        json={"label": "Kiln service", "amount": "25.00", "schedule": {"frequency": "monthly"}},
    )
    assert r.status_code == 201, r.text
    r = await logged_in.post(
        f"{API}/rules/bills/{r.json()['id']}/link",
        headers=h,
        json={
            "transaction_id": kiln,
            "pattern": "kiln repair",
            "category_ids": [str(p.supplies)],
            "label": "Kiln service",
            "schedule": {"frequency": "monthly"},
        },
    )
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "“Kiln repair” has no date, so it can't pay a month's bill. "
        "Give it a date first, with Edit transaction in its ⋯ menu."
    )
    assert await _row(app, kiln) == ("categorised", p.supplies)


async def test_bill_unlink_cannot_orphan_dateless(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, _ = await _total_page(app, household)
    async with committed(app) as s:
        food = await category(s, household, "Food")
        everyday = await s.get(Account, p.everyday)
        assert everyday is not None
        paid = (
            await add_tx(s, everyday, "-30.00", date(2026, 3, 5), counterparty="Gas Example")
        ).id
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.everyday, p.supplies)
    r = await logged_in.post(
        f"{API}/rules/bills",
        headers=h,
        json={"label": "Gas", "amount": "30.00", "schedule": {"frequency": "monthly"}},
    )
    bill = r.json()["id"]
    r = await logged_in.post(
        f"{API}/rules/bills/{bill}/link",
        headers=h,
        json={
            "transaction_id": str(paid),
            "pattern": "gas example",
            "category_ids": [str(food)],
            "label": "Gas",
            "schedule": {"frequency": "monthly"},
        },
    )
    assert r.status_code == 200, r.text
    undo = r.json()["undo"]
    undo["entries"].append(_snap(kiln, food))
    r = await logged_in.post(f"{API}/rules/bills/unlink", headers=h, json=undo)
    assert r.status_code == 409 and r.json()["detail"] == BULK_ONE
    assert await _row(app, kiln) == ("categorised", p.supplies)
    async with committed(app) as s:
        t = await s.get(BankTransaction, paid)
        assert t is not None and t.category_id == food  # the link stands


async def test_undo_never_gives_dateless_a_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p, tools = await _total_page(app, household)
    h = await csrf(logged_in)
    kiln = await _dateless(logged_in, h, p.everyday, p.supplies)
    snap = {**_snap(kiln, tools), "counts_in_month": "2026-11-01", "counts_in_source": "manual"}
    r = await logged_in.post(f"{TX}/triage/restore", headers=h, json={"previous": [snap]})
    assert r.status_code == 204, r.text
    async with committed(app) as s:
        t = await s.get(BankTransaction, uuid.UUID(kiln))
        assert t is not None
        assert (t.category_id, t.counts_in_month, t.counts_in_source) == (tools, None, None)
