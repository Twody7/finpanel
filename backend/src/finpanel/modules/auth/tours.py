"""Which guided tours a person has seen, and whether they turned tours off. Kept on their own
row (`user.tours`: `{"seen": [...], "off": bool}`), so it follows them to any browser."""

from __future__ import annotations

import uuid
from typing import Final, get_args

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Unauthorized
from finpanel.modules.auth.models import User
from finpanel.modules.auth.schemas import TourId, ToursOut

# `TourId` lives in schemas (the routes' types need it); its values are the ids, in tour order.
TOUR_IDS: Final = get_args(TourId)


def tours_of(user: User) -> ToursOut:
    """Missing keys read as nothing seen and tours on; ids this version doesn't know are dropped."""
    stored = user.tours or {}
    seen: list[TourId] = []
    for tour_id in stored.get("seen", []):
        if tour_id in TOUR_IDS and tour_id not in seen:
            seen.append(tour_id)
    return ToursOut(seen=seen, off=stored.get("off") is True)


async def _locked(db: AsyncSession, user_id: uuid.UUID) -> User:
    # populate_existing: `current_user` already loaded this row into the session, and a plain
    # locked select would hand back that stale copy, losing what another tab saved meanwhile.
    row = (
        await db.execute(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        raise Unauthorized("Authentication required")
    return row


async def mark_seen(db: AsyncSession, user_id: uuid.UUID, tour_id: TourId) -> ToursOut:
    user = await _locked(db, user_id)
    current = tours_of(user)
    if tour_id not in current.seen:
        user.tours = {"seen": [*current.seen, tour_id], "off": current.off}
        await db.flush()
    return tours_of(user)


async def set_off(db: AsyncSession, user_id: uuid.UUID, off: bool) -> ToursOut:
    user = await _locked(db, user_id)
    current = tours_of(user)
    user.tours = {"seen": list(current.seen), "off": off}
    await db.flush()
    return tours_of(user)
