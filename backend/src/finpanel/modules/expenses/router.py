from __future__ import annotations

import uuid
from datetime import date

import httpx
from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.modules.auth.models import User
from finpanel.modules.banking.transaction_service import View
from finpanel.modules.expenses import manual, service, websearch
from finpanel.modules.expenses.descriptors import BRAVE_KEY
from finpanel.modules.expenses.schemas import (
    MONTH_PATTERN,
    PERIOD_PATTERN,
    BulkTriageIn,
    CountsOut,
    ManualDeletedOut,
    ManualEditOut,
    ManualEntryIn,
    ManualEntryPatch,
    ManualRestoreIn,
    MonthIn,
    Order,
    RestoreIn,
    TransactionOut,
    TransactionPageOut,
    TriageIn,
    TriageOut,
    WebSearchOut,
)
from finpanel.modules.settings.service import SettingsService

router = APIRouter(prefix="/transactions", tags=["transactions"])


@router.get("", response_model=TransactionPageOut)
async def list_(
    month: str | None = Query(None, pattern=MONTH_PATTERN),
    # Every entry booked in a year (by effective date), e.g. a rule's matches; not with month.
    year: int | None = Query(None, ge=2000, le=2100),
    view: View = "all",
    category_id: uuid.UUID | None = None,
    # With a month: false lists only what counts in it, leaving out entries booked in it that
    # count elsewhere, so a count or total over the month is exactly the list.
    include_booked_elsewhere: bool = True,
    account_id: uuid.UUID | None = None,
    rule_id: uuid.UUID | None = None,
    q: str | None = Query(None, max_length=100),
    cursor: str | None = Query(None, max_length=200),
    limit: int = Query(100, ge=1, le=100),
    order: Order = "desc",
    # A tracker's page: everything of the tracker's in a period ("all" or a counts-in year).
    # Not with month, year, view or rule_id.
    tracker_id: uuid.UUID | None = None,
    period: str | None = Query(None, pattern=PERIOD_PATTERN),
    # With tracker_id only: its own accounts' entries with no category, no transfer and not
    # excluded (what its figures' "No category" lines sum, plus the pending ones).
    no_category: bool = False,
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
        year=year,
        include_booked_elsewhere=include_booked_elsewhere,
        tracker_id=tracker_id,
        period=period,
        no_category=no_category,
    )


@router.post(
    "",
    response_model=TransactionOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def add(
    body: ManualEntryIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TransactionOut:
    out = await manual.add(db, user.household_id, user.id, body, today=date.today())
    await db.commit()
    return out


@router.post(
    "/undelete",
    response_model=TransactionOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def undelete(
    body: ManualRestoreIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TransactionOut:
    out = await manual.undelete(db, user.household_id, user.id, body, today=date.today())
    await db.commit()
    return out


@router.patch(
    "/{transaction_id}", response_model=ManualEditOut, dependencies=[Depends(require_csrf)]
)
async def edit(
    transaction_id: uuid.UUID,
    body: ManualEntryPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ManualEditOut:
    out = await manual.edit(
        db, user.household_id, user.id, transaction_id, body, today=date.today()
    )
    await db.commit()
    return out


@router.delete(
    "/{transaction_id}", response_model=ManualDeletedOut, dependencies=[Depends(require_csrf)]
)
async def remove(
    transaction_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ManualDeletedOut:
    out = await manual.delete(db, user.household_id, user.id, transaction_id)
    await db.commit()
    return out


@router.get("/counts", response_model=CountsOut)
async def counts(
    month: str | None = Query(None, pattern=MONTH_PATTERN),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> CountsOut:
    return await service.counts(db, user.household_id, month)


@router.get("/{transaction_id}/web-search", response_model=WebSearchOut)
async def web_search(
    transaction_id: uuid.UUID,
    user: User = Depends(current_user),
    svc: SettingsService = Depends(settings_service),
    client: httpx.AsyncClient = Depends(websearch.get_search_client),
    db: AsyncSession = Depends(get_session),
) -> WebSearchOut:
    # Rate-limited per client in main.py; the query is never logged (websearch.py).
    return await websearch.web_search(
        db, user.household_id, transaction_id, api_key=await svc.get(BRAVE_KEY), client=client
    )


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
