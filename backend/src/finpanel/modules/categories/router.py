from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.categories import service
from finpanel.modules.categories.models import Category
from finpanel.modules.categories.schemas import CategoryIn, CategoryOut, CategoryPatch, OrderIn

router = APIRouter(prefix="/categories", tags=["categories"])


def _out(c: Category, used: set[uuid.UUID] | None = None) -> CategoryOut:
    return CategoryOut(
        id=c.id,
        name=c.name,
        emoji=c.emoji,
        kind=c.kind,
        is_utility=c.is_utility,
        unit=c.unit,
        sort_order=c.sort_order,
        archived_at=c.archived_at,
        tracker_id=c.tracker_id,
        in_use=used is not None and c.id in used,
    )


@router.get("", response_model=list[CategoryOut])
async def list_(
    include_archived: bool = False,
    include_trackers: bool = False,
    _: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> list[CategoryOut]:
    used = await service.used_ids(db)
    return [
        _out(c, used)
        for c in await service.list_categories(
            db, include_archived, trackers="all" if include_trackers else "none"
        )
    ]


@router.post(
    "",
    response_model=CategoryOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def create(
    body: CategoryIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> CategoryOut:
    cat = await service.create_category(db, user.household_id, user.id, **body.model_dump())
    await db.commit()
    return _out(cat)


@router.post("/seed", response_model=list[CategoryOut], dependencies=[Depends(require_csrf)])
async def seed(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[CategoryOut]:
    cats = await service.seed_defaults(db, user.household_id, user.id)
    await db.commit()
    return [_out(c) for c in cats]


@router.put("/order", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)])
async def order(
    body: OrderIn,
    tracker_id: uuid.UUID | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await service.reorder(db, user.id, body.ids, tracker_id=tracker_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{category_id}", response_model=CategoryOut, dependencies=[Depends(require_csrf)])
async def patch(
    category_id: uuid.UUID,
    body: CategoryPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> CategoryOut:
    fields = body.model_dump(exclude_none=True)
    if "unit" in body.model_fields_set:
        fields["unit"] = body.unit
    cat = await service.update_category(db, user.id, category_id, **fields)
    await db.commit()
    return _out(cat)


@router.post(
    "/{category_id}/restore", response_model=CategoryOut, dependencies=[Depends(require_csrf)]
)
async def restore(
    category_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> CategoryOut:
    cat = await service.restore_category(db, user.id, category_id)
    await db.commit()
    return _out(cat)


@router.delete(
    "/{category_id}/permanent",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def delete(
    category_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    """Delete a category nothing uses (409 otherwise: archive it instead)."""
    await service.delete_category(db, user.id, category_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/{category_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def archive(
    category_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await service.archive_category(db, user.id, category_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
