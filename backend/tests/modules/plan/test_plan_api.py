from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.banking.service import list_accounts
from finpanel.modules.household.models import Household
from finpanel.modules.plan import months
from tests.modules.plan.conftest import add_tx, balance, bank_account, committed, csrf, role

THIS = months.text(months.of(date.today()))
LAST = months.text(months.add(months.of(date.today()), -1))


async def _setup(app: FastAPI, household: Household) -> None:
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        saving = await bank_account(household, s, name="Saving", uid="u2")
        await balance(s, joint, "1500")
        await role(s, household, joint, "everyday", buffer="100")
        await role(s, household, saving, "savings", share="100")


async def test_plan_confirm_and_reopen_over_http(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    h = await csrf(logged_in)
    view = (await logged_in.get(f"/api/v1/plan/{THIS}")).json()
    assert view["status"] == "ready" and Decimal(view["breakdown"]["available"]) == Decimal("1400")
    added = await logged_in.post(
        f"/api/v1/plan/{THIS}/one-offs", headers=h, json={"label": "Gift", "amount": "50"}
    )
    assert added.status_code == 200
    one_off = added.json()["one_offs"][0]["id"]
    patched = await logged_in.patch(
        f"/api/v1/plan/{THIS}/one-offs/{one_off}", headers=h, json={"amount": "40"}
    )
    assert Decimal(patched.json()["breakdown"]["available"]) == Decimal("1360")
    confirmed = await logged_in.post(f"/api/v1/plan/{THIS}/confirm", headers=h, json={})
    assert confirmed.status_code == 200, confirmed.json()
    body = confirmed.json()
    assert body["status"] == "planned" and Decimal(body["transfers"][0]["amount"]) == Decimal(
        "1360"
    )
    assert (
        await logged_in.post(f"/api/v1/plan/{THIS}/confirm", headers=h, json={})
    ).status_code == 409
    reopened = await logged_in.post(f"/api/v1/plan/{THIS}/reopen", headers=h)
    assert reopened.json()["status"] == "ready" and reopened.json()["transfers"][0]["id"] is None
    assert (await logged_in.delete(f"/api/v1/plan/{THIS}/one-offs/{one_off}", headers=h)).json()[
        "one_offs"
    ] == []


async def test_confirm_answers_the_soft_gate_with_its_own_problem_type(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    async with committed(app) as s:
        joint = (await list_accounts(s, household.id))[0].account
        await add_tx(s, joint, "-5", months.add(months.first(THIS), -1))
    h = await csrf(logged_in)
    gated = await logged_in.post(f"/api/v1/plan/{THIS}/confirm", headers=h, json={})
    assert gated.status_code == 409 and gated.json()["type"].endswith("/previous-month-open")
    ok = await logged_in.post(
        f"/api/v1/plan/{THIS}/confirm", headers=h, json={"acknowledge_open_previous": True}
    )
    assert ok.status_code == 200 and ok.json()["previous_open"] == LAST


async def test_current_summarises_this_month(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    body = (await logged_in.get("/api/v1/plan/current")).json()
    assert body["month"] == THIS and body["configured"] is True
    assert body["status"] == "ready" and Decimal(body["available"]) == Decimal("1400")
    assert (body["transfers_done"], body["transfers_total"]) == (0, 0)


async def test_a_month_that_is_not_a_month_is_refused(logged_in: httpx.AsyncClient) -> None:
    assert (await logged_in.get("/api/v1/plan/2026-13")).status_code == 422


async def test_closing_last_month_over_http(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    h = await csrf(logged_in)
    assert (await logged_in.post(f"/api/v1/plan/{THIS}/close", headers=h)).status_code == 409
    closed = await logged_in.post(f"/api/v1/plan/{LAST}/close", headers=h)
    assert closed.status_code == 200 and closed.json()["status"] == "closed"
    again = await logged_in.post(f"/api/v1/plan/{LAST}/reclose", headers=h)
    assert again.status_code == 200 and again.json()["close"]["closed_at"] is not None
    async with committed(app) as s:
        actions = [a for (a,) in await s.execute(select(AuditLog.action))]
    # "Update figures" in the UI; the audit key stays, so history isn't split.
    assert actions.count("plan.month_closed") == 1 and actions.count("plan.month_reclosed") == 1
