"""Closing a month: what is still open, the snapshot, and what changed since."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.expenses import summary as expenses_summary
from finpanel.modules.investments import valuation as investments_valuation
from finpanel.modules.plan import months
from finpanel.modules.plan.compute import ZERO
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.models import (
    MonthClose,
    MonthCloseBalance,
    MonthCloseCategory,
    MonthlyPlan,
)
from finpanel.modules.plan.schemas import CategoryChangeOut, CloseOut


async def close_row(
    session: AsyncSession, household_id: uuid.UUID, month: date
) -> MonthClose | None:
    return (
        await session.execute(
            select(MonthClose).where(
                MonthClose.household_id == household_id, MonthClose.month == month
            )
        )
    ).scalar_one_or_none()


async def close_view(
    session: AsyncSession,
    household_id: uuid.UUID,
    month: date,
    closed: MonthClose | None,
    open_transfers: int,
    ctx: Ctx,
) -> CloseOut:
    found = await changes(session, household_id, month, closed) if closed else []
    unsorted = (await tx.count_views(session, household_id, month))["triage"]
    return CloseOut(
        closable=ctx.today >= months.add(month, 1),
        closed_at=closed.closed_at if closed else None,
        open_unsorted=unsorted,
        open_transfers=open_transfers,
        spent=closed.spent if closed else None,
        income=closed.income if closed else None,
        net=closed.net if closed else None,
        changes=found,
        changed=bool(found),
    )


async def _closed_categories(
    session: AsyncSession, close_id: uuid.UUID
) -> dict[uuid.UUID, Decimal]:
    rows = (
        await session.execute(
            select(MonthCloseCategory).where(MonthCloseCategory.close_id == close_id)
        )
    ).scalars()
    return {r.category_id: r.amount for r in rows}


async def changes(
    session: AsyncSession, household_id: uuid.UUID, month: date, closed: MonthClose
) -> list[CategoryChangeOut]:
    """Live category totals against the snapshot: late entries, and entries moved into or
    out of the month since it was closed. Largest change first."""
    live = await expenses_summary.month_summary(session, household_id, months.text(month))
    before = await _closed_categories(session, closed.id)
    after = {c.category_id: c.total for c in live.categories}
    out = [
        CategoryChangeOut(category_id=cid, before=b, after=a, delta=a - b)
        for cid in set(before) | set(after)
        if (b := before.get(cid, ZERO)) != (a := after.get(cid, ZERO))
    ]
    return sorted(out, key=lambda c: (-abs(c.delta), str(c.category_id)))


async def close_month(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    ctx: Ctx,
    *,
    again: bool,
) -> None:
    """Take (or, with `again`, retake) the month's snapshot. From the first day of M+1."""
    if ctx.today < months.add(month, 1):
        raise Conflict("A month can be closed from the first day of the next")
    existing = await close_row(session, household_id, month)
    if again and existing is None:
        raise Conflict("This month isn't closed yet")
    if not again and existing is not None:
        raise Conflict("This month is already closed")
    live = await expenses_summary.month_summary(session, household_id, months.text(month))
    plan_id = (
        await session.execute(
            select(MonthlyPlan.id).where(
                MonthlyPlan.household_id == household_id, MonthlyPlan.month == month
            )
        )
    ).scalar_one_or_none()
    row = existing or MonthClose(household_id=household_id, month=month)
    row.closed_at = datetime.now(UTC)
    row.spent, row.income, row.net, row.currency = live.spent, live.income, live.net, live.currency
    row.plan_id = plan_id
    session.add(row)
    await session.flush()
    if existing is not None:
        for table in (MonthCloseBalance, MonthCloseCategory):
            await session.execute(delete(table).where(table.close_id == row.id))
    for b in await banking.balances_as_of(session, household_id, months.last_day(month)):
        session.add(
            MonthCloseBalance(
                close_id=row.id,
                account_id=b.account_id,
                amount=b.amount,
                currency=b.currency,
                as_of=b.captured_at,
            )
        )
    for c in live.categories:
        session.add(MonthCloseCategory(close_id=row.id, category_id=c.category_id, amount=c.total))
    await session.flush()
    await investments_valuation.freeze_month(session, household_id, month)
    await audit(
        session,
        "plan.month_reclosed" if again else "plan.month_closed",
        actor_user_id=actor_id,
        target_type="month_close",
        target_id=str(row.id),
        metadata={"month": months.text(month), "net": str(live.net)},
    )
