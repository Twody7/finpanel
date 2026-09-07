from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.household.models import Household


async def get_household(session: AsyncSession) -> Household | None:
    return (await session.execute(select(Household))).scalar_one_or_none()
