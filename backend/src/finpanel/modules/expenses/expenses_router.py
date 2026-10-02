from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user
from finpanel.modules.auth.models import User
from finpanel.modules.expenses import summary
from finpanel.modules.expenses.schemas import MONTH_PATTERN, MonthSummaryOut, YearOut

router = APIRouter(prefix="/expenses", tags=["expenses"])


@router.get("/summary", response_model=MonthSummaryOut)
async def month_summary(
    month: str = Query(pattern=MONTH_PATTERN),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> MonthSummaryOut:
    return await summary.month_summary(db, user.household_id, month)


@router.get("/year", response_model=YearOut)
async def year(
    year: int = Query(ge=2000, le=2100),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> YearOut:
    return await summary.year_view(db, user.household_id, year)
