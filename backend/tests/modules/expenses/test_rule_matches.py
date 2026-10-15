"""A rule's "Matched this year" count and the list its link opens are one predicate."""

from __future__ import annotations

from datetime import date

import httpx
from fastapi import FastAPI

from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf


async def test_a_rules_year_count_equals_the_list_its_link_opens(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    # GET /rules counts from the server's today, so the fixture follows the calendar.
    year = date.today().year
    async with committed(app) as s:
        current = await bank_account(household, s, name="Current", uid="u1")
        hidden = await bank_account(household, s, name="Saving", uid="u2")
        hidden.in_expenses = False
        bakery = await category(s, household, "Bakery")
        other = await category(s, household, "Other")
        seen = [
            await add_tx(s, current, "-2.10", date(year, m, d), counterparty="Corner Bakery")
            for m, d in ((1, 9), (2, 14), (3, 3))
        ]
        await add_tx(s, current, "-2.30", date(year - 1, 12, 30), counterparty="Corner Bakery")
        await add_tx(s, hidden, "-2.40", date(year, 2, 20), counterparty="Corner Bakery")
        resorted = await add_tx(
            s, current, "-2.50", date(year, 3, 20), counterparty="Corner Bakery"
        )
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={"pattern": "Corner Bakery", "action": "categorise", "category_ids": [str(bakery)]},
    )
    assert created.status_code == 201
    # Rule matching never looks at in_expenses: it sorted all six.
    assert created.json()["applied"] == 6
    rule_id = created.json()["rule"]["id"]
    by_hand = await logged_in.put(
        f"/api/v1/transactions/{resorted.id}/triage",
        headers=h,
        json={"outcome": {"kind": "category", "category_id": str(other)}},
    )
    assert by_hand.status_code == 200

    (rule,) = (await logged_in.get("/api/v1/rules")).json()
    assert (rule["matched_this_year"], rule["matched_year"]) == (3, year)
    assert rule["last_match"] == date(year, 3, 3).isoformat()

    page = await logged_in.get(
        "/api/v1/transactions", params={"rule_id": rule_id, "year": rule["matched_year"]}
    )
    assert page.status_code == 200
    body = page.json()
    assert body["total"] == 3
    assert [i["id"] for i in body["items"]] == [str(t.id) for t in reversed(seen)]
    # No month was sent, so no row counts elsewhere.
    assert not any(i["counted_elsewhere"] for i in body["items"])


async def test_a_month_and_a_year_together_are_refused(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get("/api/v1/transactions", params={"month": "2026-09", "year": 2026})
    assert r.status_code == 400
    assert r.json()["detail"] == "Give a month or a year, not both"


async def test_a_year_out_of_range_is_refused(logged_in: httpx.AsyncClient) -> None:
    for bad in (1999, 2101):
        r = await logged_in.get("/api/v1/transactions", params={"year": bad})
        assert r.status_code == 422


async def test_a_saved_rule_reports_per_year_what_each_years_list_holds(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """The toast's figure for a year is the rule-mode list for that year: hidden accounts and
    pending entries are left out, and entries of another year are counted under it."""
    async with committed(app) as s:
        current = await bank_account(household, s, name="Current", uid="u1")
        hidden = await bank_account(household, s, name="Saving", uid="u2")
        hidden.in_expenses = False
        bakery = await category(s, household, "Bakery")
        await add_tx(s, current, "-2.10", date(2024, 12, 31), counterparty="Corner Bakery")
        await add_tx(s, current, "-2.20", date(2025, 1, 1), counterparty="Corner Bakery")
        await add_tx(s, current, "-2.30", date(2025, 6, 2), counterparty="Corner Bakery")
        await add_tx(s, hidden, "-2.40", date(2025, 2, 20), counterparty="Corner Bakery")
        await add_tx(s, hidden, "-2.50", date(2023, 2, 20), counterparty="Corner Bakery")
        await add_tx(
            s, current, "-2.60", date(2025, 7, 1), counterparty="Corner Bakery", status="pending"
        )
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={"pattern": "Corner Bakery", "action": "categorise", "category_ids": [str(bakery)]},
    )
    assert created.status_code == 201
    body = created.json()
    # Every account's entries were sorted; only the shown ones are reported by year.
    assert body["applied"] == 5
    assert body["years"] == [
        {"year": 2025, "applied": 2, "adopted": 0, "listed": 2},
        {"year": 2024, "applied": 1, "adopted": 0, "listed": 1},
    ]
    for y in body["years"]:
        page = await logged_in.get(
            "/api/v1/transactions", params={"rule_id": body["rule"]["id"], "year": y["year"]}
        )
        assert page.json()["total"] == y["listed"] == y["applied"] + y["adopted"]
    # The hidden account's year has no list, so it is not reported.
    assert 2023 not in [y["year"] for y in body["years"]]


async def test_a_rule_applying_only_to_a_hidden_account_reports_no_year(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        hidden = await bank_account(household, s, name="Saving", uid="u2")
        hidden.in_expenses = False
        bakery = await category(s, household, "Bakery")
        await add_tx(s, hidden, "-2.40", date(2025, 2, 20), counterparty="Corner Bakery")
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={"pattern": "Corner Bakery", "action": "categorise", "category_ids": [str(bakery)]},
    )
    assert created.status_code == 201
    assert (created.json()["applied"], created.json()["years"]) == (1, [])


async def test_an_edit_reports_the_whole_year_list_its_view_opens(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    """An edit sorts a few more entries; the year's list also holds what the rule sorted
    before. `listed` is that list's total, the figure the toast sets beside View."""
    async with committed(app) as s:
        current = await bank_account(household, s, name="Current", uid="u1")
        bakery = await category(s, household, "Bakery")
        for m in (1, 2, 3):
            await add_tx(s, current, "-2.10", date(2025, m, 9), counterparty="Corner Bakery")
        later = [
            await add_tx(s, current, "-2.20", date(2025, m, 9), counterparty="Bakery Corner Ltd")
            for m in (4, 5)
        ]
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={"pattern": "Corner Bakery", "action": "categorise", "category_ids": [str(bakery)]},
    )
    rule_id = created.json()["rule"]["id"]
    assert created.json()["years"] == [{"year": 2025, "applied": 3, "adopted": 0, "listed": 3}]
    edited = await logged_in.patch(
        f"/api/v1/rules/{rule_id}", headers=h, json={"pattern": "Corner", "apply": True}
    )
    assert edited.status_code == 200
    body = edited.json()
    assert sorted(body["applied_ids"]) == sorted(str(t.id) for t in later)
    assert body["years"] == [{"year": 2025, "applied": 2, "adopted": 0, "listed": 5}]
    page = await logged_in.get("/api/v1/transactions", params={"rule_id": rule_id, "year": 2025})
    assert page.json()["total"] == 5
