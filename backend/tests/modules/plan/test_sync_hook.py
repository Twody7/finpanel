from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import sync_hooks
from finpanel.modules.banking import sync
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.banking.provider import ProviderTransactionPage
from finpanel.modules.expenses import manual
from finpanel.modules.expenses.schemas import ManualEntryIn, ManualEntryPatch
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


async def _line_and_entry(
    household: Household, db: AsyncSession, entry_id: object
) -> tuple[object, BankTransaction]:
    plan = await service.plan_row(db, household.id, THIS)
    (line,) = await service.transfers_of(db, plan.id)  # type: ignore[union-attr]
    entry = await db.get(BankTransaction, entry_id, populate_existing=True)
    assert entry is not None
    return line, entry


async def _hand_entry(household: Household, db: AsyncSession, joint: object) -> object:
    out = await manual.add(
        db,
        household.id,
        household.id,
        ManualEntryIn(
            account_id=joint.id,  # type: ignore[attr-defined]
            effective_date=date.today(),
            amount=Decimal("-500"),
            description="Crypto X top up",
        ),
        today=date.today(),
    )
    line, entry = await _line_and_entry(household, db, out.id)
    assert (line.state, line.transaction_id) == ("matched", entry.id)  # type: ignore[attr-defined]
    assert (entry.classification, entry.triage_source) == ("transfer", "plan")
    return out.id


async def _edit(household: Household, db: AsyncSession, entry_id: object, **body: object) -> None:
    await manual.edit(
        db,
        household.id,
        household.id,
        entry_id,
        ManualEntryPatch(**body),
        today=date.today(),  # type: ignore[arg-type]
    )


async def test_an_edited_entry_that_still_fits_is_ticked_again(
    household: Household, db: AsyncSession
) -> None:
    joint = await _plan(household, db)
    entry_id = await _hand_entry(household, db, joint)
    await _edit(household, db, entry_id, description="Crypto X savings")
    line, entry = await _line_and_entry(household, db, entry_id)
    assert (line.state, line.transaction_id) == ("matched", entry.id)  # type: ignore[attr-defined]
    assert (entry.classification, entry.triage_source) == ("transfer", "plan")


async def test_an_edited_amount_that_no_longer_fits_leaves_the_line_to_do(
    household: Household, db: AsyncSession
) -> None:
    joint = await _plan(household, db)
    entry_id = await _hand_entry(household, db, joint)
    await _edit(household, db, entry_id, amount=Decimal("-480"))
    line, entry = await _line_and_entry(household, db, entry_id)
    assert (line.state, line.transaction_id, line.matched_at) == ("todo", None, None)  # type: ignore[attr-defined]
    assert (entry.classification, entry.triage_source) == (None, None)


async def test_a_synced_entry_whose_amount_changes_lets_its_line_go(
    household: Household, db: AsyncSession
) -> None:
    joint = await _plan(household, db)
    provider = FakeBankProvider()

    def page(amount: str) -> list[ProviderTransactionPage]:
        return [
            ProviderTransactionPage(
                (
                    make_transaction(
                        amount,
                        entry_reference="c3",
                        booking_date=date.today(),
                        counterparty_name="Crypto X",
                        remittance_information="TOP UP",
                    ),
                ),
                None,
            )
        ]

    provider.pages = page("-500.00")
    await sync.sync_account(db, provider, joint, now=datetime.now(UTC))  # type: ignore[arg-type]
    plan = await service.plan_row(db, household.id, THIS)
    (line,) = await service.transfers_of(db, plan.id)  # type: ignore[union-attr]
    entry_id = line.transaction_id
    assert line.state == "matched" and entry_id is not None

    provider.pages = page("-480.00")
    await sync.sync_account(db, provider, joint, now=datetime.now(UTC))  # type: ignore[arg-type]
    line, entry = await _line_and_entry(household, db, entry_id)
    assert (line.state, line.transaction_id) == ("todo", None)  # type: ignore[attr-defined]
    assert (entry.classification, entry.triage_source) == (None, None)

    provider.pages = page("-501.00")  # back within €5: ticked again
    await sync.sync_account(db, provider, joint, now=datetime.now(UTC))  # type: ignore[arg-type]
    line, entry = await _line_and_entry(household, db, entry_id)
    assert (line.state, line.transaction_id) == ("matched", entry.id)  # type: ignore[attr-defined]
    assert (entry.classification, entry.triage_source) == ("transfer", "plan")
