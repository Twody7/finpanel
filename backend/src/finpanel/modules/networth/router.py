from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.networth import service
from finpanel.modules.networth.schemas import ItemIn, ItemOut, ItemPatch, ValueIn, ValueOut

router = APIRouter(prefix="/networth", tags=["networth"])


@router.get("/items", response_model=list[ItemOut])
async def list_items(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[ItemOut]:
    return await service.list_items(db, user.household_id)


@router.post(
    "/items",
    response_model=ItemOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def create_item(
    body: ItemIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> ItemOut:
    out = await service.create_item(db, user.id, user.household_id, body)
    await db.commit()
    return out


@router.patch("/items/{item_id}", response_model=ItemOut, dependencies=[Depends(require_csrf)])
async def update_item(
    item_id: uuid.UUID,
    body: ItemPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ItemOut:
    out = await service.update_item(db, user.id, user.household_id, item_id, body)
    await db.commit()
    return out


@router.delete(
    "/items/{item_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def delete_item(
    item_id: uuid.UUID, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> Response:
    await service.delete_item(db, user.id, user.household_id, item_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/items/{item_id}/values", response_model=list[ValueOut])
async def list_values(
    item_id: uuid.UUID, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[ValueOut]:
    return await service.list_values(db, user.household_id, item_id)


@router.post(
    "/items/{item_id}/values",
    response_model=ValueOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def add_value(
    item_id: uuid.UUID,
    body: ValueIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ValueOut:
    out = await service.add_value(db, user.id, user.household_id, item_id, body)
    await db.commit()
    return out


@router.patch(
    "/items/{item_id}/values/{value_id}",
    response_model=ValueOut,
    dependencies=[Depends(require_csrf)],
)
async def update_value(
    item_id: uuid.UUID,
    value_id: uuid.UUID,
    body: ValueIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ValueOut:
    out = await service.update_value(db, user.id, user.household_id, item_id, value_id, body)
    await db.commit()
    return out


@router.delete(
    "/items/{item_id}/values/{value_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def delete_value(
    item_id: uuid.UUID,
    value_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await service.delete_value(db, user.id, user.household_id, item_id, value_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
