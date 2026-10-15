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
