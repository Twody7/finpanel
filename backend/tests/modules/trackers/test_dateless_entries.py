"""Entries added by hand without a date: only a Total-so-far tracker's, and undo keeps them so."""

from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal

import httpx
from fastapi import FastAPI

from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.categories.models import Category
from finpanel.modules.expenses.models import ExpenseImport, ImportedMonthTotal
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import category, csrf
from tests.modules.trackers.conftest import Page, add_tx, committed, make_page

BASE = "/api/v1/transactions"
RULE = "Only an entry of a tracker followed by its total can be without a date"


def today() -> date:
    """Read at each use: a run that crosses midnight must compare with the server's today."""
    return date.today()


async def _total_page(app: FastAPI, household: Household, kind: str = "both") -> Page:
    p = await make_page(app, household, kind)
    async with committed(app) as s:
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.follow_by = "total"
    return p


def _entry(account: uuid.UUID, **over: object) -> dict[str, object]:
    return {
        "account_id": str(account),
        "effective_date": None,
        "amount": "-25.00",
        "description": "Kiln repair",
        **over,
    }


async def test_add_without_date_on_total_trackers_own_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    r = await logged_in.post(BASE, headers=h, json=_entry(p.own))
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["date_known"] is False
    assert body["effective_date"] == today().isoformat()
    assert body["booking_date"] == today().isoformat()
    assert body["counts_in_source"] is None
    assert body["counts_in_month"] == today().strftime("%Y-%m")  # the stored day's month


async def test_add_without_date_in_total_trackers_category_on_shared_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    r = await logged_in.post(BASE, headers=h, json=_entry(p.everyday, category_id=str(p.supplies)))
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["date_known"], body["category_id"], body["triage_source"]) == (
        False,
        str(p.supplies),
        "manual",
    )
    # A dated entry still says so.
    dated = await logged_in.post(
        BASE,
        headers=h,
        json=_entry(p.everyday, effective_date=today().isoformat(), category_id=str(p.supplies)),
    )
    assert dated.status_code == 201 and dated.json()["date_known"] is True


async def test_add_without_date_refused_elsewhere(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household)  # followed over time
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    for body in (
        _entry(p.own),
        _entry(p.everyday, category_id=str(p.supplies)),
        _entry(p.everyday, category_id=str(food)),
        _entry(p.everyday),
    ):
        r = await logged_in.post(BASE, headers=h, json=body)
        assert r.status_code == 409, body
        assert r.json()["detail"] == RULE
    async with committed(app) as s:
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.follow_by = "total"
    # Its tracker followed by its total now; a household category or none stays refused.
    for body in (_entry(p.everyday, category_id=str(food)), _entry(p.everyday)):
        r = await logged_in.post(BASE, headers=h, json=body)
        assert r.status_code == 409 and r.json()["detail"] == RULE
    assert (await logged_in.post(BASE, headers=h, json=_entry(p.own))).status_code == 201


async def test_edit_removes_and_gives_back_a_date(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household, "out")
    async with committed(app) as s:
        hobbies = await category(s, household, "Hobbies")
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.spending_counted_in = hobbies
    h = await csrf(logged_in)
    day = today().replace(day=1)
    month = day.strftime("%Y-%m")
    added = await logged_in.post(
        BASE, headers=h, json=_entry(p.own, effective_date=day.isoformat())
    )
    assert added.status_code == 201 and added.json()["date_known"] is True
    entry_id = added.json()["id"]

    async def hobbies_total() -> Decimal | None:
        r = await logged_in.get("/api/v1/expenses/summary", params={"month": month})
        totals = {c["category_id"]: Decimal(c["total"]) for c in r.json()["categories"]}
        return totals.get(str(hobbies))

    assert await hobbies_total() == Decimal("-25.00")

    r = await logged_in.patch(f"{BASE}/{entry_id}", headers=h, json={"effective_date": None})
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["entry"]["date_known"] is False
    assert out["before"]["date_known"] is True
    assert out["before"]["effective_date"] == day.isoformat()
    assert await hobbies_total() is None

    # Undo: the date it had, back in the household category's total.
    back = await logged_in.patch(
        f"{BASE}/{entry_id}", headers=h, json={"effective_date": out["before"]["effective_date"]}
    )
    assert back.status_code == 200, back.text
    assert back.json()["entry"]["date_known"] is True
    assert back.json()["entry"]["effective_date"] == day.isoformat()
    assert back.json()["before"]["date_known"] is False
    assert await hobbies_total() == Decimal("-25.00")


async def test_going_dateless_keeps_the_day_it_was_added_and_drops_its_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    last_month = (today().replace(day=1) - timedelta(days=1)).replace(day=1)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.own, effective_date=last_month.isoformat())
        )
    ).json()
    moved = await logged_in.put(
        f"{BASE}/{added['id']}/month", headers=h, json={"month": today().strftime("%Y-%m")}
    )
    assert moved.status_code == 200, moved.text
    r = await logged_in.patch(f"{BASE}/{added['id']}", headers=h, json={"effective_date": None})
    assert r.status_code == 200, r.text
    entry = r.json()["entry"]
    async with committed(app) as s:
        row = await s.get(BankTransaction, uuid.UUID(added["id"]))
        assert row is not None
        stored = row.created_at.date()
        assert (row.counts_in_month, row.counts_in_source, row.date_known) == (None, None, False)
    assert entry["effective_date"] == stored.isoformat()
    # The person's month the edit dropped comes back with undo.
    assert [s["counts_in_source"] for s in r.json()["previous"]] == ["manual"]


async def test_dateless_stays_dateless_after_switch_to_time(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    dateless = (await logged_in.post(BASE, headers=h, json=_entry(p.own))).json()
    dated = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.own, effective_date=today().isoformat())
        )
    ).json()
    async with committed(app) as s:
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.follow_by = "time"
    r = await logged_in.patch(f"{BASE}/{dateless['id']}", headers=h, json={"amount": "-12.00"})
    assert r.status_code == 200, r.text
    assert r.json()["entry"]["date_known"] is False
    assert Decimal(r.json()["entry"]["amount"]) == Decimal("-12.00")
    assert r.json()["before"]["date_known"] is False
    still = await logged_in.patch(
        f"{BASE}/{dateless['id']}", headers=h, json={"effective_date": None}
    )
    assert still.status_code == 200 and still.json()["entry"]["date_known"] is False
    refused = await logged_in.patch(
        f"{BASE}/{dated['id']}", headers=h, json={"effective_date": None}
    )
    assert refused.status_code == 409
    assert refused.json()["detail"] == RULE


async def test_undo_of_giving_a_date_after_switch_to_time(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    dateless = (await logged_in.post(BASE, headers=h, json=_entry(p.own))).json()
    async with committed(app) as s:
        t = await s.get(Tracker, p.tracker)
        assert t is not None
        t.follow_by = "time"
    given = await logged_in.patch(
        f"{BASE}/{dateless['id']}", headers=h, json={"effective_date": today().isoformat()}
    )
    assert given.status_code == 200, given.text
    assert given.json()["before"]["date_known"] is False
    back = {"effective_date": None, "amount": "-25.00", "description": "Kiln repair"}
    # Without the flag, taking the date away is going dateless: an Over-time tracker refuses it.
    plain = await logged_in.patch(f"{BASE}/{dateless['id']}", headers=h, json=back)
    assert plain.status_code == 409 and plain.json()["detail"] == RULE
    # The edit's Undo puts back what was: it needs the entry to be its tracker's, nothing more.
    undone = await logged_in.patch(
        f"{BASE}/{dateless['id']}", headers=h, json={**back, "undo": True}
    )
    assert undone.status_code == 200, undone.text
    assert undone.json()["entry"]["date_known"] is False
    assert undone.json()["entry"]["tracker_id"] == str(p.tracker)


async def test_undo_flag_cannot_make_a_household_entry_dateless(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.everyday, effective_date=today().isoformat())
        )
    ).json()
    r = await logged_in.patch(
        f"{BASE}/{added['id']}", headers=h, json={"effective_date": None, "undo": True}
    )
    assert r.status_code == 409 and r.json()["detail"] == RULE
    async with committed(app) as s:
        row = await s.get(BankTransaction, uuid.UUID(added["id"]))
        assert row is not None and row.date_known is True


async def test_delete_and_undo_keeps_no_date(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.everyday, category_id=str(p.sales), amount="40.00")
        )
    ).json()
    gone = await logged_in.delete(f"{BASE}/{added['id']}", headers=h)
    assert gone.status_code == 200, gone.text
    body = gone.json()
    assert body["entry"]["date_known"] is False
    assert body["entry"]["effective_date"] == added["effective_date"]
    back = await logged_in.post(f"{BASE}/undelete", headers=h, json=body)
    assert back.status_code == 201, back.text
    restored = back.json()
    assert (restored["id"], restored["date_known"], restored["category_id"]) == (
        added["id"],
        False,
        str(p.sales),
    )
    assert restored["effective_date"] == added["effective_date"]


async def test_undo_of_a_delete_cannot_make_an_entry_dateless_elsewhere(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.everyday, effective_date=today().isoformat())
        )
    ).json()
    body = (await logged_in.delete(f"{BASE}/{added['id']}", headers=h)).json()
    body["entry"]["date_known"] = False
    r = await logged_in.post(f"{BASE}/undelete", headers=h, json=body)
    assert r.status_code == 409 and r.json()["detail"] == RULE


async def test_no_date_skips_future_and_import_floor(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    async with committed(app) as s:
        food = await category(s, household, "Food")
        imp = ExpenseImport(household_id=household.id, file_name="invented.xlsx", year=today().year)
        s.add(imp)
        await s.flush()
        s.add(
            ImportedMonthTotal(
                import_id=imp.id,
                household_id=household.id,
                month=today().replace(day=1),
                category_id=food,
                amount=Decimal("-100"),
                currency="EUR",
            )
        )
    h = await csrf(logged_in)
    dated = await logged_in.post(
        BASE, headers=h, json=_entry(p.own, effective_date=today().isoformat())
    )
    assert dated.status_code == 422
    r = await logged_in.post(BASE, headers=h, json=_entry(p.own))
    assert r.status_code == 201, r.text
    edited = await logged_in.patch(
        f"{BASE}/{r.json()['id']}", headers=h, json={"description": "Glaze"}
    )
    assert edited.status_code == 200, edited.text
    gone = (await logged_in.delete(f"{BASE}/{r.json()['id']}", headers=h)).json()
    assert (await logged_in.post(f"{BASE}/undelete", headers=h, json=gone)).status_code == 201


async def test_a_rule_month_never_lands_on_a_dateless_entry(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    rule = {
        "pattern": "kiln repair",
        "action": "categorise",
        "category_ids": [str(p.supplies)],
        "months_earlier": 1,
    }
    assert (await logged_in.post("/api/v1/rules", headers=h, json=rule)).status_code == 201
    r = await logged_in.post(BASE, headers=h, json=_entry(p.own))
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["category_id"], body["triage_source"]) == (str(p.supplies), "rule")
    assert body["counts_in_source"] is None


async def test_bank_entry_never_dateless(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    async with committed(app) as s:
        own = await s.get(Account, p.own)
        assert own is not None
        synced = await add_tx(s, own, "-3.50", today())
    h = await csrf(logged_in)
    r = await logged_in.patch(f"{BASE}/{synced.id}", headers=h, json={"effective_date": None})
    assert r.status_code == 409
    assert "added by hand" in r.json()["detail"]


async def test_an_explicit_null_date_is_something_to_change(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    added = (await logged_in.post(BASE, headers=h, json=_entry(p.own))).json()
    assert (await logged_in.patch(f"{BASE}/{added['id']}", headers=h, json={})).status_code == 422
    missing_date = {k: v for k, v in _entry(p.own).items() if k != "effective_date"}
    assert (await logged_in.post(BASE, headers=h, json=missing_date)).status_code == 422


async def test_going_dateless_refused_when_deciding_again_takes_its_tracker_category(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    rule = {"pattern": "kiln repair", "action": "categorise", "category_ids": [str(p.supplies)]}
    assert (await logged_in.post("/api/v1/rules", headers=h, json=rule)).status_code == 201
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.everyday, effective_date=today().isoformat())
        )
    ).json()
    assert (added["category_id"], added["triage_source"]) == (str(p.supplies), "rule")
    # New text: the rule's choice goes, and nothing makes it the tracker's again.
    r = await logged_in.patch(
        f"{BASE}/{added['id']}",
        headers=h,
        json={"effective_date": None, "description": "Bus ticket"},
    )
    assert r.status_code == 409 and r.json()["detail"] == RULE
    (row,) = (await logged_in.get(BASE, params={"month": today().strftime("%Y-%m")})).json()[
        "items"
    ]
    assert (row["date_known"], row["category_id"], row["description"]) == (
        True,
        str(p.supplies),
        "Kiln repair",
    )


async def _kiln_rule(client: httpx.AsyncClient, h: dict[str, str], p: Page) -> None:
    rule = {"pattern": "kiln repair", "action": "categorise", "category_ids": [str(p.supplies)]}
    assert (await client.post("/api/v1/rules", headers=h, json=rule)).status_code == 201


async def test_going_dateless_refused_when_a_rule_moves_it_to_an_over_time_tracker(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    async with committed(app) as s:
        garden = Tracker(household_id=household.id, name="Garden beds", kind="out")
        s.add(garden)
        await s.flush()
        seeds = Category(
            household_id=household.id, name="Seeds", emoji="x", kind="expense", tracker_id=garden.id
        )
        s.add(seeds)
        await s.flush()
        seeds_id = seeds.id
    h = await csrf(logged_in)
    await _kiln_rule(logged_in, h, p)
    rule = {"pattern": "seed tray", "action": "categorise", "category_ids": [str(seeds_id)]}
    assert (await logged_in.post("/api/v1/rules", headers=h, json=rule)).status_code == 201
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.everyday, effective_date=today().isoformat())
        )
    ).json()
    assert added["category_id"] == str(p.supplies)
    r = await logged_in.patch(
        f"{BASE}/{added['id']}",
        headers=h,
        json={"effective_date": None, "description": "Seed tray"},
    )
    assert r.status_code == 409 and r.json()["detail"] == RULE
    async with committed(app) as s:
        row = await s.get(BankTransaction, uuid.UUID(added["id"]))
        assert row is not None
        assert (row.date_known, row.category_id, row.counterparty_name) == (
            True,
            p.supplies,
            "Kiln repair",
        )


async def test_a_dateless_entry_left_in_no_tracker_category_is_refused_by_name(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    await _kiln_rule(logged_in, h, p)
    added = (
        await logged_in.post(
            BASE, headers=h, json=_entry(p.everyday, effective_date=today().isoformat())
        )
    ).json()
    gone = await logged_in.patch(f"{BASE}/{added['id']}", headers=h, json={"effective_date": None})
    assert gone.status_code == 200, gone.text
    assert (gone.json()["entry"]["date_known"], gone.json()["entry"]["triage_source"]) == (
        False,
        "rule",
    )
    r = await logged_in.patch(
        f"{BASE}/{added['id']}", headers=h, json={"description": "Bus ticket"}
    )
    assert r.status_code == 409
    assert r.json()["detail"] == (
        "“Kiln repair” has no date, so it can only be in a tracker's category. "
        "Give it a date first, with Edit transaction in its ⋯ menu."
    )
    async with committed(app) as s:
        row = await s.get(BankTransaction, uuid.UUID(added["id"]))
        assert row is not None
        assert (row.date_known, row.category_id, row.counterparty_name) == (
            False,
            p.supplies,
            "Kiln repair",
        )


async def test_the_refusal_names_the_entry_as_the_list_shows_it(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    await _kiln_rule(logged_in, h, p)
    added = (
        await logged_in.post(
            BASE,
            headers=h,
            json=_entry(
                p.everyday, effective_date=today().isoformat(), description="Kiln repair DBIT"
            ),
        )
    ).json()
    assert added["description"] == "Kiln repair"
    gone = await logged_in.patch(f"{BASE}/{added['id']}", headers=h, json={"effective_date": None})
    assert gone.status_code == 200, gone.text
    r = await logged_in.patch(
        f"{BASE}/{added['id']}", headers=h, json={"description": "Bus ticket"}
    )
    assert r.status_code == 409
    assert r.json()["detail"].startswith("“Kiln repair” has no date")


async def test_giving_back_the_stored_day_as_its_date(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    added = (await logged_in.post(BASE, headers=h, json=_entry(p.own))).json()
    stored = added["effective_date"]
    r = await logged_in.patch(f"{BASE}/{added['id']}", headers=h, json={"effective_date": stored})
    assert r.status_code == 200, r.text
    entry = r.json()["entry"]
    assert (entry["date_known"], entry["effective_date"]) == (True, stored)
    assert r.json()["before"]["date_known"] is False


async def test_undelete_refuses_a_stored_day_in_the_future(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await _total_page(app, household)
    h = await csrf(logged_in)
    added = (await logged_in.post(BASE, headers=h, json=_entry(p.own))).json()
    body = (await logged_in.delete(f"{BASE}/{added['id']}", headers=h)).json()
    body["entry"]["effective_date"] = (today() + timedelta(days=2)).isoformat()
    r = await logged_in.post(f"{BASE}/undelete", headers=h, json=body)
    assert r.status_code == 422
    body["entry"]["effective_date"] = (today() + timedelta(days=1)).isoformat()
    assert (await logged_in.post(f"{BASE}/undelete", headers=h, json=body)).status_code == 201
