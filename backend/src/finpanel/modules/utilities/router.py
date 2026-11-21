from __future__ import annotations

from datetime import UTC, date, datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user
from finpanel.modules.auth.models import User
from finpanel.modules.utilities import service
from finpanel.modules.utilities.schemas import UtilitiesOut

router = APIRouter(prefix="/utilities", tags=["utilities"])


def today() -> date:
    """Days are UTC days. Tests patch this."""
    return datetime.now(UTC).date()


@router.get("", response_model=UtilitiesOut)
async def utilities_year(
    year: int | None = Query(default=None),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> UtilitiesOut:
    now = today()
    chosen = now.year if year is None else year
    if chosen < 2000 or chosen > now.year:
        raise HTTPException(422, f"year must be from 2000 to {now.year}")
    return await service.year(db, user.household_id, chosen, today=now)
