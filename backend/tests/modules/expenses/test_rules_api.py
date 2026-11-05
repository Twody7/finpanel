from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category, committed, csrf


async def test_rule_lifecycle_over_http(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s)
        food = await category(s, household, "Food")
        hit = await add_tx(s, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
        hit_id = str(hit.id)
    h = await csrf(logged_in)
    preview = await logged_in.post(
        "/api/v1/rules/preview", headers=h, json={"pattern": "Corner Grocer", "month": "2026-09"}
    )
    assert preview.json()["matches"] == 1
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "Corner Grocer",
            "action": "categorise",
            "category_ids": [str(food)],
            "is_recurring": True,
        },
    )
    assert created.status_code == 201
    assert created.json()["applied"] == 1
    # The ids let the list show the newly sorted rows in place instead of refetching.
    assert created.json()["applied_ids"] == [hit_id]
    rule = created.json()["rule"]
    assert (rule["pattern"], rule["is_recurring"]) == ("corner grocer", True)
    patched = await logged_in.patch(
        f"/api/v1/rules/{rule['id']}", headers=h, json={"enabled": False}
    )
    assert patched.json()["rule"]["enabled"] is False
    assert (patched.json()["applied"], patched.json()["applied_ids"]) == (0, [])
    listed = (await logged_in.get("/api/v1/rules")).json()
    assert [r["id"] for r in listed] == [rule["id"]]
    assert (await logged_in.delete(f"/api/v1/rules/{rule['id']}", headers=h)).status_code == 204
    assert (await logged_in.get("/api/v1/rules")).json() == []


async def test_rule_audit_rows_carry_no_pattern(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    h = await csrf(logged_in)
    await logged_in.post(
        "/api/v1/rules", headers=h, json={"pattern": "secret shop", "action": "exclude"}
    )
    async with app.state.session_factory() as s:
        rows = (
            (await s.execute(select(AuditLog).where(AuditLog.action == "rule.created")))
            .scalars()
            .all()
        )
    assert len(rows) == 1
    assert "secret" not in str(rows[0].metadata_)


async def test_validation_errors(logged_in: httpx.AsyncClient) -> None:
    h = await csrf(logged_in)
    no_cat = await logged_in.post(
        "/api/v1/rules", headers=h, json={"pattern": "x", "action": "categorise"}
    )
    assert no_cat.status_code == 422
    digits = await logged_in.post(
        "/api/v1/rules", headers=h, json={"pattern": "1234", "action": "exclude"}
    )
    assert digits.status_code == 400


async def test_month_shift_validation_and_round_trip(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        power = await category(s, household, "Electricity")
    h = await csrf(logged_in)
    base = {"pattern": "edp", "action": "categorise", "category_ids": [str(power)]}
    bad = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={**base, "month_shift": {"months_earlier": 2, "next_month_from_day": 25}},
    )
    assert bad.status_code == 422
    for shift in ({"months_earlier": 13}, {"next_month_from_day": 1}):
        r = await logged_in.post("/api/v1/rules", headers=h, json={**base, "month_shift": shift})
        assert r.status_code == 422
    ok = await logged_in.post(
        "/api/v1/rules", headers=h, json={**base, "month_shift": {"months_earlier": 2}}
    )
    assert ok.status_code == 201
    assert ok.json()["rule"]["month_shift"] == {"months_earlier": 2, "next_month_from_day": None}
    prev = await logged_in.post(
        "/api/v1/rules/preview",
        headers=h,
        json={"pattern": "edp", "month_shift": {"months_earlier": 2}},
    )
    assert prev.json()["moves_month"] == 0


async def test_adopt_ids_are_capped_and_reported(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        a = await bank_account(household, s)
        food = await category(s, household, "Food")
        row = await add_tx(
            s,
            a,
            "-1.00",
            date(2026, 7, 12),
            counterparty="EDP",
            classification="categorised",
            category_id=food,
            triage_source="manual",
        )
        row_id = str(row.id)
    h = await csrf(logged_in)
    base = {"pattern": "edp", "action": "categorise", "category_ids": [str(food)]}
    too_many = await logged_in.post(
        "/api/v1/rules", headers=h, json={**base, "adopt_ids": [str(uuid.uuid4())] * 501}
    )
    assert too_many.status_code == 422
    prev = await logged_in.post(
        "/api/v1/rules/preview",
        headers=h,
        json={**base, "month_shift": {"months_earlier": 2}},
    )
    assert [r["id"] for r in prev.json()["adoptable"]] == [row_id]
    ok = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={**base, "month_shift": {"months_earlier": 2}, "adopt_ids": [row_id]},
    )
    body = ok.json()
    assert (body["adopted"], body["applied"], body["applied_ids"]) == (1, 0, [row_id])
    # The entry it took is in the rule's 2026 list, and reported as taken there.
    assert body["years"] == [{"year": 2026, "applied": 0, "adopted": 1, "listed": 1}]


async def test_a_rules_amount_and_label_round_trip_over_http(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        food = await category(s, household, "Food")
    h = await csrf(logged_in)
    created = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={
            "pattern": "corner bakery",
            "action": "categorise",
            "category_ids": [str(food)],
            "amount": {"value": "-3.50", "currency": "EUR"},
            "label": " Bakery ",
        },
    )
    assert created.status_code == 201
    rule = created.json()["rule"]
    assert Decimal(rule["amount"]["value"]) == Decimal("-3.5")
    assert (rule["amount"]["currency"], rule["label"]) == ("EUR", "Bakery")
    listed = (await logged_in.get("/api/v1/rules")).json()
    assert listed[0]["label"] == "Bakery"
    patched = await logged_in.patch(
        f"/api/v1/rules/{rule['id']}", headers=h, json={"amount": None, "label": None}
    )
    assert (patched.json()["rule"]["amount"], patched.json()["rule"]["label"]) == (None, None)
    for bad in (
        {"value": "0", "currency": "EUR"},
        {"value": "-3.505", "currency": "EUR"},
        {"value": "-3.50", "currency": "eur"},
    ):
        r = await logged_in.post(
            "/api/v1/rules",
            headers=h,
            json={"pattern": "village butcher", "action": "exclude", "amount": bad},
        )
        assert r.status_code == 422, bad
    too_long = await logged_in.post(
        "/api/v1/rules",
        headers=h,
        json={"pattern": "village butcher", "action": "exclude", "label": "x" * 81},
    )
    assert too_long.status_code == 422


async def _post_rule(client: httpx.AsyncClient, body: dict[str, object]) -> httpx.Response:
    return await client.post("/api/v1/rules", headers=await csrf(client), json=body)


async def test_a_rule_saves_and_returns_its_schedule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cover = await category(s, household, "Cover")
    yearly = {"frequency": "yearly", "due_month": 3}
    created = await _post_rule(
        logged_in,
        {
            "pattern": "Insurer Example",
            "action": "categorise",
            "category_ids": [str(cover)],
            "is_recurring": True,
            "schedule": yearly,
        },
    )
    assert created.status_code == 201
    saved = {**yearly, "months": None}
    assert created.json()["rule"]["schedule"] == saved
    assert (await logged_in.get("/api/v1/rules")).json()[0]["schedule"] == saved


async def test_a_rule_saves_custom_months_in_calendar_order(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cover = await category(s, household, "Cover")
    body = {
        "pattern": "Water Example",
        "action": "categorise",
        "category_ids": [str(cover)],
        "is_recurring": True,
        "schedule": {"frequency": "custom", "months": [9, 1, 4]},
    }
    created = await _post_rule(logged_in, body)
    assert created.status_code == 201
    custom = {"frequency": "custom", "due_month": None, "months": [1, 4, 9]}
    assert created.json()["rule"]["schedule"] == custom
    none_ticked = await _post_rule(
        logged_in,
        {**body, "pattern": "Other", "schedule": {"frequency": "custom", "months": []}},
    )
    assert none_ticked.status_code == 422


async def test_only_a_recurring_bill_has_a_schedule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cover = await category(s, household, "Cover")
        pay = await category(s, household, "Pay", kind="income")
    quarterly = {"frequency": "quarterly", "due_month": 2}
    bodies = [
        {"action": "categorise", "category_ids": [str(cover)], "is_recurring": False},
        {"action": "categorise", "category_ids": [str(pay)], "is_recurring": True},
        {"action": "exclude", "category_ids": [], "is_recurring": True},
    ]
    for i, body in enumerate(bodies):
        r = await _post_rule(logged_in, {"pattern": f"Thing {i}", "schedule": quarterly, **body})
        assert r.status_code == 422
        assert r.json()["detail"] == "Only a recurring bill has a schedule"


async def test_turning_recurring_off_resets_the_schedule(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        cover = await category(s, household, "Cover")
    created = await _post_rule(
        logged_in,
        {
            "pattern": "Insurer Example",
            "action": "categorise",
            "category_ids": [str(cover)],
            "is_recurring": True,
            "schedule": {"frequency": "yearly", "due_month": 3},
        },
    )
    rule_id = created.json()["rule"]["id"]
    patched = await logged_in.patch(
        f"/api/v1/rules/{rule_id}", headers=await csrf(logged_in), json={"is_recurring": False}
    )
    assert patched.status_code == 200
    assert patched.json()["rule"]["schedule"] == {
        "frequency": "monthly",
        "due_month": None,
        "months": None,
    }
