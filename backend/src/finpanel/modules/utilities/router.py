from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

from fastapi import APIRouter, Body, Depends, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.expenses.schemas import MONTH_PATTERN
from finpanel.modules.utilities import service
from finpanel.modules.utilities.errors import Unprocessable
from finpanel.modules.utilities.schemas import ReadingIn, UtilitiesOut

router = APIRouter(prefix="/utilities", tags=["utilities"])


def today() -> date:
    """Days are UTC days. Tests patch this."""
    return datetime.now(UTC).date()


@router.get("", response_model=UtilitiesOut)
async def utilities_year(
    year: int | None = Query(default=None, ge=2000),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> UtilitiesOut:
    now = today()
    chosen = now.year if year is None else year
    if chosen > now.year:
        raise Unprocessable(f"year must be from 2000 to {now.year}")
    return await service.year(db, user.household_id, chosen, today=now)


@router.put(
    "/{category_id}/months/{month}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def set_reading(
    category_id: uuid.UUID,
    month: str = Path(pattern=MONTH_PATTERN),
    body: ReadingIn = Body(),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    first = date(int(month[:4]), int(month[5:]), 1)
    await service.set_reading(
        db, user.household_id, category_id, first, body.consumption, today=today()
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
