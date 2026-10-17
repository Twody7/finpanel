from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.banking.service import list_accounts
from finpanel.modules.household.models import Household
from finpanel.modules.plan import months
from finpanel.modules.plan.models import MonthlyPlan, PlanTransfer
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


async def test_a_confirmed_plan_shows_an_accounts_current_name_and_its_frozen_figures(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    h = await csrf(logged_in)
    confirmed = (await logged_in.post(f"/api/v1/plan/{THIS}/confirm", headers=h, json={})).json()
    (joint,) = confirmed["balances"]
    async with committed(app) as s:
        # Money moves after Confirm: the confirmed figures must not follow it.
        await balance(s, (await list_accounts(s, household.id))[0].account, "9000")
    renamed = await logged_in.patch(
        f"/api/v1/accounts/{joint['account_id']}", headers=h, json={"display_name": "Our joint"}
    )
    assert renamed.status_code == 200, renamed.text
    view = (await logged_in.get(f"/api/v1/plan/{THIS}")).json()
    assert view["status"] == "planned"
    assert view["balances"] == [{**joint, "display_name": "Our joint"}]
    assert view["breakdown"] == confirmed["breakdown"]
    assert [t["display_name"] for t in view["transfers"]] == ["Saving"]


async def test_a_confirmed_plan_keeps_the_frozen_name_of_a_deleted_account(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _setup(app, household)
    async with committed(app) as s:
        spare = await bank_account(household, s, name="Spare", uid="u3")
        await role(s, household, spare, "everyday")
    h = await csrf(logged_in)
    confirmed = (await logged_in.post(f"/api/v1/plan/{THIS}/confirm", headers=h, json={})).json()
    assert [b["display_name"] for b in confirmed["balances"]] == ["Joint", "Spare"]
    deleted = await logged_in.delete(
        f"/api/v1/accounts/{spare.id}", headers=h, params={"confirm_name": "Spare"}
    )
    assert deleted.status_code == 204, deleted.text
    view = (await logged_in.get(f"/api/v1/plan/{THIS}")).json()
    assert view["balances"] == confirmed["balances"]


async def _three_way(app: FastAPI, household: Household) -> None:
    """Joint holds 1653.69 with a 100 buffer: 1553.69 to split 50 / 25 / 25."""
    async with committed(app) as s:
        joint = await bank_account(household, s, name="Joint")
        saving = await bank_account(household, s, name="Saving", uid="u2")
        broker = await bank_account(household, s, name="Broker", uid="u3")
        crypto = await bank_account(household, s, name="Crypto", uid="u4")
        await balance(s, joint, "1653.69")
        await role(s, household, joint, "everyday", buffer="100")
        await role(s, household, saving, "savings", share="50")
        await role(s, household, broker, "investing", share="25")
        await role(s, household, crypto, "investing", share="25")


def _amounts(view: dict[str, Any]) -> dict[str, Decimal]:
    return {t["display_name"]: Decimal(t["amount"]) for t in view["transfers"]}


async def test_the_live_plan_rounds_the_total_before_splitting_it(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _three_way(app, household)
    h = await csrf(logged_in)
    put = await logged_in.put(
        "/api/v1/settings/plan.rounding_step", headers=h, json={"value": "10"}
    )
    assert put.status_code == 200, put.text
    view = (await logged_in.get(f"/api/v1/plan/{THIS}")).json()
    assert view["status"] == "ready" and view["rounding_step"] == "10"
    assert Decimal(view["breakdown"]["available"]) == Decimal("1553.69")
    # 1550 split, not 770 + 380 + 380: the 3.69 rounding takes stays in everyday.
    assert _amounts(view) == {
        "Saving": Decimal("775.00"),
        "Broker": Decimal("387.50"),
        "Crypto": Decimal("387.50"),
    }
    assert Decimal(view["breakdown"]["remainder"]) == Decimal("3.69")


async def test_a_confirmed_plan_keeps_the_lines_it_was_frozen_with(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    await _three_way(app, household)
    h = await csrf(logged_in)
    await logged_in.put("/api/v1/settings/plan.rounding_step", headers=h, json={"value": "10"})
    confirmed = (await logged_in.post(f"/api/v1/plan/{THIS}/confirm", headers=h, json={})).json()
    assert confirmed["status"] == "planned"
    # A plan confirmed under the old rule (each line rounded on its own): its stored lines and
    # breakdown are what it shows, whatever today's rule or step would make of them.
    old = {"Saving": Decimal("770.00"), "Broker": Decimal("380.00"), "Crypto": Decimal("380.00")}
    async with committed(app) as s:
        plan = (await s.execute(select(MonthlyPlan))).scalar_one()
        names = {r.account.id: r.account.display_name for r in await list_accounts(s, household.id)}
        for t in (await s.execute(select(PlanTransfer))).scalars():
            t.amount = old[names[t.account_id]]
        frozen = dict(plan.frozen or {})
        frozen["breakdown"] = {**frozen["breakdown"], "remainder": "23.69"}
        plan.frozen = frozen
    await logged_in.put("/api/v1/settings/plan.rounding_step", headers=h, json={"value": "100"})
    async with committed(app) as s:
        await balance(s, (await list_accounts(s, household.id))[0].account, "9000")
    view = (await logged_in.get(f"/api/v1/plan/{THIS}")).json()
    assert view["status"] == "planned" and view["rounding_step"] == "10"
    assert _amounts(view) == old
    assert view["breakdown"] == {**confirmed["breakdown"], "remainder": "23.69"}
