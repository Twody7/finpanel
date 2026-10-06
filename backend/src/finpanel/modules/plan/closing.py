"""Closing a month: what is still open, the snapshot, and what changed since."""

from __future__ import annotations

import uuid
from datetime import date

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.plan import months
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.models import MonthClose
from finpanel.modules.plan.schemas import CloseOut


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
    unsorted = (await tx.count_views(session, household_id, month))["triage"]
    return CloseOut(
        closable=ctx.today >= months.add(month, 1),
        closed_at=closed.closed_at if closed else None,
        open_unsorted=unsorted,
        open_transfers=open_transfers,
        spent=closed.spent if closed else None,
        income=closed.income if closed else None,
        net=closed.net if closed else None,
        changes=[],
        changed=False,
    )
