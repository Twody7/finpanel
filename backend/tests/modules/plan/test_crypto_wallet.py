"""A crypto wallet holds coins, not money: it takes no part in the monthly plan. Every name and
figure is invented.

`household` is declared before `db` in every signature (see conftest)."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.household.models import Household
from finpanel.modules.plan import closing, matching, service
from finpanel.modules.plan.models import MonthCloseBalance
from tests.modules.plan.conftest import committed, csrf, ctx, manual_account
from tests.modules.plan.test_matching import OCT, TODAY, _confirmed

WALLET_PLAN = "A crypto wallet holds coins, not money: it takes no part in the monthly plan"
WALLET_CASH = "A crypto wallet holds coins, not money: record them on Investments"


async def _wallet(household: Household, db: AsyncSession, name: str = "Cold wallet") -> object:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=household.id,
        display_name=name,
        manual_kind="crypto_wallet",
    )


async def test_a_wallet_takes_no_plan_role_and_is_not_listed(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    async with committed(app) as s:
        wallet = await _wallet(household, s)
        await manual_account(household, s, name="Kitchen jar", manual_kind="cash")
    h = await csrf(logged_in)
    r = await logged_in.put(
        f"/api/v1/plan/settings/accounts/{wallet.id}",  # type: ignore[attr-defined]
        headers=h,
        json={"role": "investing", "share": "10"},
    )
    assert r.status_code == 409
    assert r.json()["detail"] == WALLET_PLAN
    body = (await logged_in.get("/api/v1/plan/settings")).json()
    assert [a["display_name"] for a in body["accounts"]] == ["Kitchen jar"]


async def test_the_plan_never_records_a_balance_on_a_wallet(
    household: Household, db: AsyncSession
) -> None:
    """Unreachable without a role, but guarded: a wallet given a line somehow (here, a manual
    "other" destination turned into one) still never gets a balance written."""
    s = await _confirmed(household, db)
    crypto = s["crypto"]
    crypto.manual_kind = "crypto_wallet"  # type: ignore[attr-defined]
    await db.flush()
    line = s["crypto_line"]
    await matching.set_state(db, household.id, household.id, OCT, line.id, "manual")  # type: ignore[attr-defined]
    view = await service.get_plan(db, household.id, OCT, TODAY)
    (out,) = [t for t in view.transfers if t.account_id == crypto.id]  # type: ignore[attr-defined]
    assert out.can_record_balance is False
    with pytest.raises(Conflict) as refused:
        await matching.record_balance(db, household.id, household.id, OCT, line.id)  # type: ignore[attr-defined]
    assert refused.value.detail == WALLET_CASH


async def test_a_month_close_snapshots_no_wallet_balance(
    household: Household, db: AsyncSession
) -> None:
    jar = await manual_account(household, db, name="Kitchen jar", amount="30", manual_kind="cash")
    await _wallet(household, db)
    await closing.close_month(
        db, household.id, household.id, date(2098, 12, 1), ctx(date(2099, 1, 3)), again=False
    )
    rows = (await db.execute(select(MonthCloseBalance))).scalars().all()
    assert [(r.account_id, r.amount) for r in rows] == [(jar.id, Decimal("30.0000"))]
