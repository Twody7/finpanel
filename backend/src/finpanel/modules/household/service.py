from __future__ import annotations

import uuid

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.errors import Conflict
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import SessionCreated, create_session, create_user
from finpanel.modules.household.models import Household


async def get_household(session: AsyncSession) -> Household | None:
    return (await session.execute(select(Household))).scalar_one_or_none()


async def has_users(session: AsyncSession) -> bool:
    return bool((await session.execute(select(exists().where(User.id.is_not(None))))).scalar())


async def bootstrap(
    session: AsyncSession,
    *,
    email: str,
    password: str,
    ip: str | None,
    user_agent: str | None,
    settings: Settings,
) -> SessionCreated:
    if await has_users(session):
        raise Conflict("This instance has already been set up")
    household = await get_household(session)
    if household is None:
        household = Household()
        session.add(household)
        await session.flush()
    user = await create_user(session, household.id, email, password)
    await audit(
        session,
        "household.bootstrapped",
        actor_user_id=user.id,
        target_type="household",
        target_id=str(household.id),
        metadata={},
        ip=ip,
    )
    return await create_session(session, user, ip, user_agent, settings)


async def update_household(session: AsyncSession, actor_id: uuid.UUID, **fields: str) -> Household:
    household = await get_household(session)
    assert household is not None
    for k, v in fields.items():
        if v is not None:
            setattr(household, k, v)
    await audit(
        session,
        "household.updated",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household.id),
        metadata={"fields": sorted(k for k, v in fields.items() if v is not None)},
    )
    await session.flush()
    return household


async def complete_setup(session: AsyncSession, actor_id: uuid.UUID) -> Household:
    household = await get_household(session)
    assert household is not None
    household.setup_completed = True
    await audit(
        session,
        "setup.completed",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household.id),
        metadata={},
    )
    await session.flush()
    return household
