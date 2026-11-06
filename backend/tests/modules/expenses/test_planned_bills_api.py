from __future__ import annotations

from datetime import date

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.expenses import rules
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf

BILL = {
    "label": "Car insurance",
    "amount": "480.00",
    "schedule": {"frequency": "yearly", "due_month": 3},
}


async def test_a_bill_added_by_hand_is_listed_and_editable(
    household: Household, logged_in: httpx.AsyncClient
) -> None:
    h = await csrf(logged_in)
    created = await logged_in.post("/api/v1/rules/bills", headers=h, json=BILL)
    assert created.status_code == 201
    bill = created.json()
    assert bill["currency"] == household.base_currency
    assert bill["label"] == "Car insurance"
    assert bill["schedule"] == {"frequency": "yearly", "due_month": 3, "months": None}
    assert (await logged_in.get("/api/v1/rules/bills")).json() == [bill]
    patched = await logged_in.patch(
        f"/api/v1/rules/bills/{bill['id']}", headers=h, json={"amount": "495.00"}
    )
    assert patched.status_code == 200
    assert float(patched.json()["amount"]) == 495.0
    assert patched.json()["label"] == "Car insurance"
    assert (await logged_in.delete(f"/api/v1/rules/{bill['id']}", headers=h)).status_code == 204
    assert (await logged_in.get("/api/v1/rules/bills")).json() == []


async def test_a_bill_added_by_hand_keeps_custom_months(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await csrf(logged_in)
    custom = {"frequency": "custom", "months": [2, 6, 10]}
    created = await logged_in.post(
        "/api/v1/rules/bills", headers=h, json={**BILL, "schedule": custom}
    )
    assert created.status_code == 201
    assert created.json()["schedule"] == {**custom, "due_month": None}
    yearly = await logged_in.patch(
        f"/api/v1/rules/bills/{created.json()['id']}",
        headers=h,
        json={"schedule": {"frequency": "yearly", "due_month": 6}},
    )
    assert yearly.json()["schedule"] == {"frequency": "yearly", "due_month": 6, "months": None}


async def test_two_bills_with_one_name_and_amount_both_save(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await csrf(logged_in)
    for _ in range(2):
        r = await logged_in.post("/api/v1/rules/bills", headers=h, json=BILL)
        assert r.status_code == 201
    assert len((await logged_in.get("/api/v1/rules/bills")).json()) == 2


async def test_a_bill_added_by_hand_never_matches_or_lists_as_a_rule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    h = await csrf(logged_in)
    bill = (await logged_in.post("/api/v1/rules/bills", headers=h, json=BILL)).json()
    async with committed(app) as s:
        a = await bank_account(household, s)
        await category(s, household, "Insurance")
        row = await add_tx(s, a, "-480.00", date(2026, 3, 5), counterparty="Car insurance")
        await rules.apply_rules(s, household.id, ids=[row.id])
        assert row.classification is None
        assert row.rule_id is None
        assert bill["id"] not in {str(k) for k in await rules.rule_map(s, household.id)}
        assert await rules.load_specs(s, household.id) == []
    assert (await logged_in.get("/api/v1/rules")).json() == []


@pytest.mark.parametrize(
    "body",
    [
        {**BILL, "label": ""},
        {**BILL, "label": "   "},
        {**BILL, "amount": "0"},
        {**BILL, "amount": "-5"},
        {**BILL, "amount": "1.234"},
    ],
)
async def test_a_bill_needs_a_name_and_a_positive_amount(
    logged_in: httpx.AsyncClient, body: dict[str, object]
) -> None:
    h = await csrf(logged_in)
    assert (await logged_in.post("/api/v1/rules/bills", headers=h, json=body)).status_code == 422


async def test_patching_a_linked_bill_through_the_bills_route_is_not_found(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    rule = (
        await logged_in.post(
            "/api/v1/rules",
            headers=h,
            json={"pattern": "Corner Grocer", "action": "categorise", "category_ids": [str(food)]},
        )
    ).json()["rule"]
    r = await logged_in.patch(
        f"/api/v1/rules/bills/{rule['id']}", headers=h, json={"amount": "5.00"}
    )
    assert r.status_code == 404


async def test_patching_a_bill_through_the_rules_route_is_not_found(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await csrf(logged_in)
    bill = (await logged_in.post("/api/v1/rules/bills", headers=h, json=BILL)).json()
    r = await logged_in.patch(f"/api/v1/rules/{bill['id']}", headers=h, json={"enabled": False})
    assert r.status_code == 404
