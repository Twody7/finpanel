from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.banking.transaction_service import View
from finpanel.modules.expenses import service
from finpanel.modules.expenses.schemas import (
    MONTH_PATTERN,
    BulkTriageIn,
    CountsOut,
    MonthIn,
    Order,
    RestoreIn,
    TransactionPageOut,
    TriageIn,
    TriageOut,
)

router = APIRouter(prefix="/transactions", tags=["transactions"])


@router.get("", response_model=TransactionPageOut)
async def list_(
    month: str | None = Query(None, pattern=MONTH_PATTERN),
    view: View = "all",
    category_id: uuid.UUID | None = None,
    account_id: uuid.UUID | None = None,
    rule_id: uuid.UUID | None = None,
    q: str | None = Query(None, max_length=100),
    cursor: str | None = Query(None, max_length=200),
    limit: int = Query(100, ge=1, le=100),
    order: Order = "desc",
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TransactionPageOut:
    return await service.transaction_page(
        db,
        user.household_id,
        month=month,
        view=view,
        category_id=category_id,
        account_id=account_id,
        rule_id=rule_id,
        q=q,
        cursor=cursor,
        limit=limit,
        order=order,
    )


@router.get("/counts", response_model=CountsOut)
async def counts(
    month: str | None = Query(None, pattern=MONTH_PATTERN),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> CountsOut:
    return await service.counts(db, user.household_id, month)


@router.post("/triage", response_model=TriageOut, dependencies=[Depends(require_csrf)])
async def bulk(
    body: BulkTriageIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> TriageOut:
    out = await service.triage_bulk(db, user.household_id, body)
    await db.commit()
    return out


@router.post(
    "/triage/restore", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def restore(
    body: RestoreIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> Response:
    await service.restore(db, user.household_id, body)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/{transaction_id}/triage", response_model=TriageOut, dependencies=[Depends(require_csrf)]
)
async def triage(
    transaction_id: uuid.UUID,
    body: TriageIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TriageOut:
    out = await service.triage_one(db, user.household_id, user.id, transaction_id, body)
    await db.commit()
    return out


@router.put(
    "/{transaction_id}/month", response_model=TriageOut, dependencies=[Depends(require_csrf)]
)
async def set_month(
    transaction_id: uuid.UUID,
    body: MonthIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TriageOut:
    out = await service.set_month(
        db, user.household_id, user.id, transaction_id, body, today=date.today()
    )
    await db.commit()
    return out


@router.delete(
    "/{transaction_id}/triage", response_model=TriageOut, dependencies=[Depends(require_csrf)]
)
async def clear(
    transaction_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TriageOut:
    out = await service.clear(db, user.household_id, transaction_id)
    await db.commit()
    return out
