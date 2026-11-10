from __future__ import annotations

import uuid
from decimal import Decimal

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.networth import figures, service
from finpanel.modules.networth.schemas import (
    HistoryPointOut,
    ItemIn,
    ItemOut,
    ItemPatch,
    LeftOutOut,
    NetWorthChangeOut,
    NetWorthOut,
    ValueIn,
    ValueOut,
)

router = APIRouter(prefix="/networth", tags=["networth"])


PERCENT = Decimal("0.01")


def _pct(now: Decimal, base: Decimal) -> Decimal | None:
    if base <= 0:
        return None
    return ((now - base) * 100 / base).quantize(PERCENT)


def _change(today: figures.Figures, base: figures.Figures | None) -> NetWorthChangeOut | None:
    if base is None:
        return None
    return NetWorthChangeOut(
        base_day=base.day,
        total=today.total - base.total,
        liquid=today.liquid - base.liquid,
        total_pct=_pct(today.total, base.total),
        liquid_pct=_pct(today.liquid, base.liquid),
    )


@router.get("", response_model=NetWorthOut)
async def net_worth(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> NetWorthOut:
    s = await figures.summary(db, user.household_id)
    f = s.today
    return NetWorthOut(
        currency=f.currency,
        as_of=f.day,
        total=f.total,
        liquid=f.liquid,
        cash=f.cash,
        investments=f.investments,
        owned=f.owned_liquid + f.owned_other,
        owned_liquid=f.owned_liquid,
        owed=f.owed,
        since_month_end=_change(f, s.since_month_end),
        since_year_end=_change(f, s.since_year_end),
        left_out=[LeftOutOut(name=x.name, currency=x.currency) for x in f.left_out],
        has_data=s.has_data,
    )


@router.get("/history", response_model=list[HistoryPointOut])
async def net_worth_history(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[HistoryPointOut]:
    return [
        HistoryPointOut(day=p.day, total=p.total, liquid=p.liquid, closed=p.closed)
        for p in await figures.history(db, user.household_id)
    ]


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
