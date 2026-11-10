"""Which accounts take part in the monthly routine, and how."""

from __future__ import annotations

import uuid
from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.expenses import service as expenses
from finpanel.modules.plan import months
from finpanel.modules.plan.compute import ZERO, RoundingStep
from finpanel.modules.plan.errors import Unprocessable
from finpanel.modules.plan.models import (
    MonthClose,
    MonthCloseBalance,
    MonthlyPlan,
    PlanAccount,
    PlanTransfer,
)
from finpanel.modules.plan.schemas import (
    EverydayCashOut,
    ExpectationOut,
    PlanAccountIn,
    PlanAccountOut,
    PlanSettingsOut,
)


def matched_by_money_leaving(kind: str) -> bool:
    """Whether a transfer to an account of this kind is ticked by the entry leaving its source
    alone (its role's `match_text`): an account tracked by hand, or an exchange (Kraken), has
    no entry of its own to pair with (Ruling 106). A bank's is ticked by the transfer pair."""
    return kind in ("manual", "exchange")


WALLET_NO_PLAN = "A crypto wallet holds coins, not money: it takes no part in the monthly plan"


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
    # A crypto wallet holds coins, never money: it takes no part in the plan.
    rows = [
        r
        for r in await banking.list_accounts(session, household_id)
        if not banking.is_wallet(r.account)
    ]
    rs = await roles(session, household_id)
    expected = await expenses.recurring_expectations(session, household_id, months.of(today))
    return PlanSettingsOut(
        currency=currency,
        accounts=[_out(r, rs.get(r.account.id), currency) for r in rows],
        # Only the accounts the plan splits into: listed and in its currency, as Confirm counts.
        shares_total=shares_total(
            rs, (r.account.id for r in rows if r.account.currency == currency)
        ),
        rounding_step=rounding,
        expectations=[
            ExpectationOut(
                rule_id=e.rule_id,
                label=e.label,
                named=e.named,
                rule_amount=e.rule_amount,
                kind=e.kind,
                category_id=e.category_id,
                estimate=e.estimate,
                months=e.months,
                schedule=e.schedule,
                basis=e.basis,
                planned=e.planned,
                planned_amount=e.planned_amount,
            )
            for e in expected
        ],
    )


async def everyday_cash(
    session: AsyncSession, household_id: uuid.UUID, *, currency: str
) -> EverydayCashOut:
    """The everyday accounts' balances and buffers, live (never a confirmed plan's snapshot).

    Same accounts as the plan counts (the everyday role, the household's currency, not
    archived), less an account in a child's name: Home's cells are the household's money, as
    Cash available is (Ruling 57). The plan itself still counts it.
    """
    rs = await roles(session, household_id)
    everyday = [
        row
        for row in await banking.list_accounts(session, household_id)
        if (r := rs.get(row.account.id)) is not None
        and r.role == "everyday"
        and row.account.currency == currency
        and row.account.owner_child_id is None
    ]
    total = sum((row.balance.amount for row in everyday if row.balance is not None), ZERO)
    buffers = sum((rs[row.account.id].buffer or ZERO for row in everyday), ZERO)
    return EverydayCashOut(
        currency=currency,
        accounts=len(everyday),
        account_ids=[row.account.id for row in everyday],
        total=total,
        buffers=buffers,
        after_buffers=total - buffers,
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
    if banking.is_wallet(account):
        raise Conflict(WALLET_NO_PLAN)
    if account.currency != currency:
        raise Conflict(
            "Only accounts in the household's currency can take part in the monthly plan for now"
        )
    if body.match_text is not None and not matched_by_money_leaving(account.kind):
        raise Unprocessable(
            "Only an account tracked by hand or at an exchange needs to say what transfers "
            "to it look like"
        )
    existing = (await roles(session, household_id)).get(account_id)
    row = existing or PlanAccount(household_id=household_id, account_id=account_id)
    # A new role decides whether the account shows in Expenses: everyday in, savings and
    # investing out. Saving the same role with another buffer or share leaves the person's own
    # choice from the Accounts tab alone.
    shown = body.role == "everyday" if existing is None or existing.role != body.role else None
    if account.kind == "exchange":
        shown = None  # never in Expenses, whatever its role (Ruling 112)
    # A field left out keeps what is stored where the new role can still hold it (the database
    # ties a buffer to everyday and a share to the others); otherwise it starts empty.
    buffer, share, match_text = body.buffer, body.share, body.match_text
    if body.role == "everyday":
        if buffer is None:
            buffer = existing.buffer if existing and existing.role == "everyday" else ZERO
    else:
        kept = existing is not None and existing.role != "everyday"
        if share is None:
            share = existing.share if existing and kept else ZERO
        if "match_text" not in body.model_fields_set:
            match_text = existing.match_text if existing and kept else None
    row.role, row.buffer, row.share, row.match_text = body.role, buffer, share, match_text
    session.add(row)
    await session.flush()
    if shown is not None:
        await banking.set_in_expenses(session, account, shown)
    await audit(
        session,
        "plan.account_set",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account_id),
        metadata={
            "role": body.role,
            "buffer": str(buffer) if buffer is not None else None,
            "share": str(share) if share is not None else None,
            "in_expenses": shown,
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


async def deletion_counts(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> list[tuple[str, int]]:
    """What the plan loses when an account is deleted (the rows cascade with the account).

    Its role (0 or 1), its lines in plans' checklists, and its balance rows in closed months'
    snapshots. The closed months keep their totals.
    """

    async def count(stmt: Any) -> int:
        return int((await session.execute(stmt)).scalar_one())

    role = await count(
        select(func.count()).where(
            PlanAccount.household_id == household_id, PlanAccount.account_id == account_id
        )
    )
    lines = await count(
        select(func.count())
        .select_from(PlanTransfer)
        .join(MonthlyPlan, MonthlyPlan.id == PlanTransfer.plan_id)
        .where(MonthlyPlan.household_id == household_id, PlanTransfer.account_id == account_id)
    )
    closed = await count(
        select(func.count())
        .select_from(MonthCloseBalance)
        .join(MonthClose, MonthClose.id == MonthCloseBalance.close_id)
        .where(MonthClose.household_id == household_id, MonthCloseBalance.account_id == account_id)
    )
    return [("plan_role", role), ("plan_checklist_lines", lines), ("closed_month_rows", closed)]
