from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import exists, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import SessionCreated, create_session, create_user
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.settings.service import DataKeyProvider

# Arbitrary constant identifying the transaction-scoped advisory lock bootstrap() takes to
# serialise concurrent callers (see bootstrap() for why).
_BOOTSTRAP_LOCK_ID = 727_002

ALREADY_SET_UP = "This finpanel has already been set up."


async def get_household(session: AsyncSession) -> Household | None:
    return (await session.execute(select(Household))).scalar_one_or_none()


async def require_household(session: AsyncSession) -> Household:
    household = await get_household(session)
    if household is None:
        raise NotFound("Household not found")
    return household


async def household_ids(session: AsyncSession) -> list[uuid.UUID]:
    """Every household's id (there is one), for jobs that walk them all."""
    return list((await session.execute(select(Household.id))).scalars())


async def child_ids(session: AsyncSession, household_id: uuid.UUID) -> list[uuid.UUID]:
    """The household's children, oldest first."""
    rows = await session.execute(
        select(HouseholdChild.id)
        .where(HouseholdChild.household_id == household_id)
        .order_by(HouseholdChild.created_at, HouseholdChild.id)
    )
    return list(rows.scalars())


async def has_users(session: AsyncSession) -> bool:
    return bool((await session.execute(select(exists().where(User.id.is_not(None))))).scalar())


async def bootstrap(
    session: AsyncSession,
    *,
    username: str,
    password: str,
    ip: str | None,
    user_agent: str | None,
    settings: Settings,
    keys: DataKeyProvider,
) -> SessionCreated:
    # Serialise concurrent bootstrap attempts on a transaction-scoped advisory lock. Without
    # it, a second caller's has_users() could read False in the gap between a first caller's
    # own has_users() check and its commit; by the time the second caller reached its own
    # household lookup, the first caller's household could already be committed, so the
    # second caller would find it, skip the singleton insert entirely (no unique-constraint
    # conflict to catch the race), and silently create a second user + session. The lock is
    # released automatically when this transaction commits or rolls back.
    await session.execute(text("select pg_advisory_xact_lock(:id)"), {"id": _BOOTSTRAP_LOCK_ID})
    if await has_users(session):
        raise Conflict(ALREADY_SET_UP)
    try:
        async with session.begin_nested():
            household = await get_household(session)
            if household is None:
                household = Household()
                session.add(household)
                await session.flush()
            user = await create_user(session, household.id, username, password)
            await audit(
                session,
                "household.bootstrapped",
                actor_user_id=user.id,
                target_type="household",
                target_id=str(household.id),
                metadata={},
                ip=ip,
            )
            created = await create_session(session, user, ip, user_agent, settings, keys)
    except IntegrityError:
        # Lost the race to a concurrent bootstrap request (duplicate household singleton
        # or duplicate username): treat it the same as the up-front has_users check.
        raise Conflict(ALREADY_SET_UP) from None
    return created


async def update_household(session: AsyncSession, actor_id: uuid.UUID, **fields: str) -> Household:
    household = await require_household(session)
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


async def set_setup_progress(
    session: AsyncSession, actor_id: uuid.UUID, steps: dict[str, str]
) -> Household:
    household = await require_household(session)
    steps = dict(steps)
    # The Encryption step is settled server-side by the acknowledgement; the client cannot
    # undo it (nor mark it done without acknowledging).
    steps.pop("encryption", None)
    if household.master_key_acknowledged_at is not None:
        steps["encryption"] = "done"
    household.setup_progress = steps
    await audit(
        session,
        "setup.progress",
        actor_user_id=actor_id,
        target_type="household",
        target_id=str(household.id),
        metadata={"steps": dict(steps)},
    )
    await session.flush()
    return household


async def acknowledge_master_key(session: AsyncSession, actor_id: uuid.UUID) -> Household:
    """Record that the owner saved a copy of the master key; idempotent."""
    household = await require_household(session)
    if household.master_key_acknowledged_at is None:
        household.master_key_acknowledged_at = datetime.now(UTC)
        household.setup_progress = {**household.setup_progress, "encryption": "done"}
        await audit(
            session,
            "setup.master_key_acknowledged",
            actor_user_id=actor_id,
            target_type="household",
            target_id=str(household.id),
            metadata={},
        )
        await session.flush()
    return household


async def complete_setup(session: AsyncSession, actor_id: uuid.UUID) -> Household:
    household = await require_household(session)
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
