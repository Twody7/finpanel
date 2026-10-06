"""Which accounts take part in the monthly routine, and how."""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.expenses import service as expenses
from finpanel.modules.plan import months
from finpanel.modules.plan.compute import ZERO, RoundingStep
from finpanel.modules.plan.errors import Unprocessable
from finpanel.modules.plan.models import PlanAccount
from finpanel.modules.plan.schemas import (
    ExpectationOut,
    PlanAccountIn,
    PlanAccountOut,
    PlanSettingsOut,
)


async def roles(session: AsyncSession, household_id: uuid.UUID) -> dict[uuid.UUID, PlanAccount]:
    rows = (
        await session.execute(select(PlanAccount).where(PlanAccount.household_id == household_id))
    ).scalars()
    return {r.account_id: r for r in rows}


def shares_total(rs: dict[uuid.UUID, PlanAccount], live: Iterable[uuid.UUID]) -> Decimal:
    """Shares of destinations still listed (archived accounts keep their row, not their say)."""
    return sum((rs[a].share or ZERO for a in live if a in rs and rs[a].share is not None), ZERO)


def _out(row: banking.AccountRow, r: PlanAccount | None, currency: str) -> PlanAccountOut:
    a = row.account
    return PlanAccountOut(
        account_id=a.id,
        display_name=a.display_name,
        kind=a.kind,
        currency=a.currency,
        eligible=a.currency == currency,
        balance=row.balance.amount if row.balance is not None else None,
        role=r.role if r is not None else None,
        buffer=r.buffer if r is not None else None,
        share=r.share if r is not None else None,
        match_text=r.match_text if r is not None else None,
    )


async def settings(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    currency: str,
    rounding: RoundingStep,
    today: date,
) -> PlanSettingsOut:
    rows = await banking.list_accounts(session, household_id)
    rs = await roles(session, household_id)
    expected = await expenses.recurring_expectations(session, household_id, months.of(today))
    return PlanSettingsOut(
        currency=currency,
        accounts=[_out(r, rs.get(r.account.id), currency) for r in rows],
        shares_total=shares_total(rs, (r.account.id for r in rows)),
        rounding_step=rounding,
        expectations=[
            ExpectationOut(
                rule_id=e.rule_id,
                label=e.label,
                kind=e.kind,
                category_id=e.category_id,
                estimate=e.estimate,
                months=e.months,
            )
            for e in expected
        ],
    )


async def set_role(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    body: PlanAccountIn,
    *,
    currency: str,
) -> None:
    account = await banking.get_account(session, account_id, household_id)
    if account.archived_at is not None:
        raise NotFound("Account not found")
    if account.currency != currency:
        raise Conflict(
            "Only accounts in the household's currency can take part in the monthly plan for now"
        )
    if body.match_text is not None and account.kind != "manual":
        raise Unprocessable(
            "Only an account tracked by hand needs to say what transfers to it look like"
        )
    row = (await roles(session, household_id)).get(account_id) or PlanAccount(
        household_id=household_id, account_id=account_id
    )
    row.role, row.buffer, row.share, row.match_text = (
        body.role,
        body.buffer,
        body.share,
        body.match_text,
    )
    session.add(row)
    await session.flush()
    await audit(
        session,
        "plan.account_set",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account_id),
        metadata={
            "role": body.role,
            "buffer": str(body.buffer) if body.buffer is not None else None,
            "share": str(body.share) if body.share is not None else None,
        },
    )


async def remove_role(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, account_id: uuid.UUID
) -> None:
    row = (await roles(session, household_id)).get(account_id)
    if row is None:
        return
    await session.delete(row)
    await session.flush()
    await audit(
        session,
        "plan.account_removed",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account_id),
        metadata={},
    )
