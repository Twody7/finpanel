"""The household's people. Reading the list sits under /household; the writes sit under /auth,
so they share sign-in's strict rate limit (main.py)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_session, current_user, require_csrf
from finpanel.core.security import client_ip
from finpanel.modules.auth import people
from finpanel.modules.auth.models import Session, User
from finpanel.modules.auth.schemas import AddPerson, OwnPassword, PersonAdded, PersonOut

router = APIRouter(tags=["people"])


@router.get("/household/people", response_model=list[PersonOut])
async def list_people(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[PersonOut]:
    return [people.person_out(p, user.id) for p in await people.list_people(db, user.household_id)]


@router.post(
    "/auth/people",
    response_model=PersonAdded,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def add_person(
    body: AddPerson,
    request: Request,
    user: User = Depends(current_user),
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> PersonAdded:
    person, temporary = await people.add_person(
        db, user, body.password, body.username, client_ip(request), session_id=sess.id
    )
    await db.commit()
    return PersonAdded(person=people.person_out(person, user.id), temporary_password=temporary)


@router.post(
    "/auth/people/{person_id}/reset",
    response_model=PersonAdded,
    dependencies=[Depends(require_csrf)],
)
async def reset_sign_in(
    person_id: uuid.UUID,
    body: OwnPassword,
    request: Request,
    user: User = Depends(current_user),
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> PersonAdded:
    person, temporary = await people.reset_sign_in(
        db, user, body.password, person_id, client_ip(request), session_id=sess.id
    )
    await db.commit()
    return PersonAdded(person=people.person_out(person, user.id), temporary_password=temporary)


@router.post(
    "/auth/people/{person_id}/remove",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def remove_person(
    person_id: uuid.UUID,
    body: OwnPassword,
    request: Request,
    user: User = Depends(current_user),
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await people.remove_person(
        db, user, body.password, person_id, client_ip(request), session_id=sess.id
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


__all__ = ["router"]
