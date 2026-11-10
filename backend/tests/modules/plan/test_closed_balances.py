from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.household.models import Household
from finpanel.modules.plan import closing, service
from tests.modules.plan.conftest import bank_account, ctx
from tests.modules.plan.test_closing import _snapshot

D = Decimal


async def test_closed_balances_by_month(household: Household, db: AsyncSession) -> None:
    assert await service.closed_balances(db, household.id) == {}
    joint = await bank_account(household, db, name="Joint")
    await _snapshot(db, joint.id, "800", datetime(2026, 9, 20, tzinfo=UTC))
    await _snapshot(db, joint.id, "650", datetime(2026, 10, 20, tzinfo=UTC))
    today = ctx(date(2026, 11, 3))
    for month in (date(2026, 9, 1), date(2026, 10, 1)):
        await closing.close_month(db, household.id, household.id, month, today, again=False)
    got = await service.closed_balances(db, household.id)
    assert got == {
        date(2026, 9, 1): [service.ClosedBalance(joint.id, D("800"), "EUR")],
        date(2026, 10, 1): [service.ClosedBalance(joint.id, D("650"), "EUR")],
    }
