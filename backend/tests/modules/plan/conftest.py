# `household` must be declared BEFORE `db` in every test signature in this package.
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.models import PlanAccount
from tests.modules.expenses.conftest import (  # noqa: F401 (re-exported for this package)
    NOW,
    add_tx,
    bank_account,
    category,
    committed,
    csrf,
)


def ctx(today: date, rounding: str = "none") -> Ctx:
    return Ctx(today=today, currency="EUR", rounding=rounding)  # type: ignore[arg-type]


async def manual_account(
    household: Household,
    db: AsyncSession,
    name: str = "Exchange",
    amount: str = "0",
    currency: str = "EUR",
    manual_kind: str = "other",
) -> Account:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=household.id,
        display_name=name,
        manual_kind=manual_kind,
        currency=currency,
        amount=Decimal(amount),
    )


async def balance(db: AsyncSession, account: Account, amount: str) -> None:
    await banking.record_balance(
        db,
        account,
        amount=Decimal(amount),
        currency=account.currency,
        balance_type="CLBD",
        reference_date=None,
        source="provider",
    )


async def role(
    db: AsyncSession,
    household: Household,
    account: Account,
    kind: str,
    *,
    buffer: str | None = None,
    share: str | None = None,
    match_text: str | None = None,
) -> None:
    db.add(
        PlanAccount(
            household_id=household.id,
            account_id=account.id,
            role=kind,
            buffer=Decimal(buffer or "0") if kind == "everyday" else None,
            share=Decimal(share) if share is not None else None,
            match_text=match_text,
        )
    )
    await db.flush()
