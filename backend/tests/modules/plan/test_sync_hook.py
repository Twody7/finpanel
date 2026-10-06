from __future__ import annotations

from datetime import UTC, date, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import sync_hooks
from finpanel.modules.banking import sync
from finpanel.modules.banking.provider import ProviderTransactionPage
from finpanel.modules.household.models import Household
from finpanel.modules.plan import descriptors, matching, months, service
from tests.modules.banking.conftest import FakeBankProvider, make_transaction
from tests.modules.plan.conftest import balance, bank_account, ctx, manual_account, role

descriptors.register()
THIS = months.of(date.today())


def test_the_checklist_hook_runs_after_the_expenses_hooks() -> None:
    names = [name for name, _ in sync_hooks.all()]
    assert names.index("plan.checklist") > names.index("expenses.rules")
    assert names.index("expenses.rules") > names.index("expenses.transfers")


async def _plan(household: Household, db: AsyncSession) -> object:
    joint = await bank_account(household, db, name="Joint")
    crypto = await manual_account(household, db, name="Crypto")
    await balance(db, joint, "500")
    await role(db, household, joint, "everyday")
    await role(db, household, crypto, "investing", share="100", match_text="crypto x")
    await service.confirm(
        db, household.id, household.id, THIS, ctx(date.today()), acknowledge_open_previous=True
    )
    plan = await service.plan_row(db, household.id, THIS)
    plan.confirmed_at = datetime.combine(THIS, datetime.min.time(), tzinfo=UTC)  # type: ignore[union-attr]
    await db.flush()
    return joint


async def test_a_sync_ticks_the_checklist(household: Household, db: AsyncSession) -> None:
    joint = await _plan(household, db)
    provider = FakeBankProvider()
    provider.pages = [
        ProviderTransactionPage(
            (
                make_transaction(
                    "-500.00",
                    entry_reference="c1",
                    booking_date=date.today(),
                    counterparty_name="Crypto X",
                    remittance_information="TOP UP",
                ),
            ),
            None,
        )
    ]
    await sync.sync_account(db, provider, joint, now=datetime.now(UTC))  # type: ignore[arg-type]
    plan = await service.plan_row(db, household.id, THIS)
    (line,) = await service.transfers_of(db, plan.id)  # type: ignore[union-attr]
    assert line.state == "matched"


async def test_a_failing_checklist_hook_keeps_the_sync_ok(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    joint = await _plan(household, db)

    async def _boom(*args: object, **kwargs: object) -> int:
        raise RuntimeError("boom")

    monkeypatch.setattr(matching, "match_open_plans", _boom)
    provider = FakeBankProvider()
    provider.pages = [
        ProviderTransactionPage(
            (make_transaction("-1.00", entry_reference="c2", booking_date=date.today()),), None
        )
    ]
    result = await sync.sync_account(db, provider, joint, now=datetime.now(UTC))  # type: ignore[arg-type]
    assert result.status == "ok"
