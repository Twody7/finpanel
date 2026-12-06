"""F5: an undo the client carries back puts back only what the normal routes allow: no
household category on a tracker's own account through a bill link's undo, and no month an
entry could never have been set to count in."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import httpx
from fastapi import FastAPI

from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import category, csrf
from tests.modules.trackers.conftest import add_tx, committed, make_page

API = "/api/v1"


def _snap(id_: Any, category_id: Any = None, month: date | None = None) -> dict[str, object]:
    return {
        "id": str(id_),
        "classification": "categorised" if category_id else None,
        "category_id": str(category_id) if category_id else None,
        "triage_source": "manual" if category_id else None,
        "rule_id": None,
        "suggested_rule_id": None,
        "transfer_peer_id": None,
        "counts_in_month": month.isoformat() if month else None,
        "counts_in_source": "manual" if month else None,
    }


async def test_bill_unlink_cannot_put_a_household_category_on_a_tracker_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household)
    async with committed(app) as s:
        food = await category(s, household, "Food")
        everyday = await s.get(Account, p.everyday)
        own = await s.get(Account, p.own)
        assert everyday is not None and own is not None
        paid = (
            await add_tx(s, everyday, "-30.00", date(2026, 3, 5), counterparty="Gas Example")
        ).id
        stall = (await add_tx(s, own, "-9.00", date(2026, 3, 2))).id
    h = await csrf(logged_in)
    bill = (
        await logged_in.post(
            f"{API}/rules/bills",
            headers=h,
            json={"label": "Gas", "amount": "30.00", "schedule": {"frequency": "monthly"}},
        )
    ).json()["id"]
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
    undo["entries"].append(_snap(stall, food))
    r = await logged_in.post(f"{API}/rules/bills/unlink", headers=h, json=undo)
    assert r.status_code == 409 and "belongs to a tracker" in r.text
    async with committed(app) as s:
        t = await s.get(BankTransaction, stall)
        assert t is not None and t.category_id is None


async def test_restore_refuses_a_month_set_month_would_refuse(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    p = await make_page(app, household)
    booked = date.today().replace(day=1) - timedelta(days=40)
    async with committed(app) as s:
        everyday = await s.get(Account, p.everyday)
        assert everyday is not None
        row = (await add_tx(s, everyday, "-12.00", booked)).id
    h = await csrf(logged_in)
    url = f"{API}/transactions/triage/restore"
    month = booked.replace(day=1)
    far = month.replace(year=month.year - 5)
    ahead = (date.today().replace(day=1) + timedelta(days=32)).replace(day=1)
    for bad in (far, ahead):
        r = await logged_in.post(url, headers=h, json={"previous": [_snap(row, month=bad)]})
        assert r.status_code == 422, (bad, r.text)
    async with committed(app) as s:
        t = await s.get(BankTransaction, row)
        assert t is not None and t.counts_in_month is None
    r = await logged_in.post(url, headers=h, json={"previous": [_snap(row, month=month)]})
    assert r.status_code == 204, r.text
