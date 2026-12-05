from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.banking import service as banking
from finpanel.modules.categories import service as categories
from finpanel.modules.categories.schemas import CategoryOut
from finpanel.modules.expenses.schemas import PERIOD_PATTERN
from finpanel.modules.trackers import figures, service
from finpanel.modules.trackers.models import Tracker
from finpanel.modules.trackers.schemas import (
    AccountPreviewOut,
    BringInIn,
    BringInPreviewOut,
    OrderIn,
    TrackerAccountIn,
    TrackerCategoryIn,
    TrackerFiguresOut,
    TrackerIn,
    TrackerOut,
    TrackerPatch,
)

router = APIRouter(prefix="/trackers", tags=["trackers"])


async def _outs(db: AsyncSession, user: User, trackers: list[Tracker]) -> list[TrackerOut]:
    cats = await categories.list_categories(db, include_archived=True, trackers="all")
    used = await categories.used_ids(db)
    own = await banking.tracker_accounts(db, user.household_id)
    accounts: dict[uuid.UUID, list[uuid.UUID]] = {}
    for account_id, tracker_id in own.items():
        accounts.setdefault(tracker_id, []).append(account_id)
    undated = await service.undated(
        db,
        user.household_id,
        {c.id: c.tracker_id for c in cats if c.tracker_id is not None},
        own,
    )
    out = []
    for t in trackers:
        mine = [c for c in cats if c.tracker_id == t.id]
        dateless = undated.get(t.id, service.Undated())
        out.append(
            TrackerOut(
                id=t.id,
                name=t.name,
                kind=t.kind,
                follow_by=t.follow_by,
                income_counted_in=t.income_counted_in,
                spending_counted_in=t.spending_counted_in,
                sort_order=t.sort_order,
                archived_at=t.archived_at,
                category_count=len(mine),
                account_ids=accounts.get(t.id, []),
                # Its own accounts hold an entry without a date in none of its categories:
                # deleting would free them and leave it in no tracker.
                in_use=any(c.id in used for c in mine) or dateless.stray,
                undated=dateless.count,
            )
        )
    return out


@router.get("", response_model=list[TrackerOut])
async def list_(
    include_archived: bool = False,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> list[TrackerOut]:
    return await _outs(
        db, user, await service.list_trackers(db, user.household_id, include_archived)
    )


@router.post(
    "",
    response_model=TrackerOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def create(
    body: TrackerIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> TrackerOut:
    t = await service.create(
        db, user.household_id, user.id, name=body.name, kind=body.kind, follow_by=body.follow_by
    )
    await db.commit()
    return (await _outs(db, user, [t]))[0]


@router.put("/order", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)])
async def order(
    body: OrderIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> Response:
    await service.reorder(db, user.household_id, user.id, body.ids)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/{tracker_id}", response_model=TrackerOut, dependencies=[Depends(require_csrf)])
async def patch(
    tracker_id: uuid.UUID,
    body: TrackerPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TrackerOut:
    fields: dict[str, object] = {}
    if body.name is not None:
        fields["name"] = body.name
    if body.kind is not None:
        fields["kind"] = body.kind
    if body.follow_by is not None:
        fields["follow_by"] = body.follow_by
    for side in ("income_counted_in", "spending_counted_in"):
        if side in body.model_fields_set:
            fields[side] = getattr(body, side)
    t = await service.update(db, user.household_id, user.id, tracker_id, **fields)  # type: ignore[arg-type]
    await db.commit()
    return (await _outs(db, user, [t]))[0]


@router.post(
    "/{tracker_id}/archive", response_model=TrackerOut, dependencies=[Depends(require_csrf)]
)
async def archive(
    tracker_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TrackerOut:
    t = await service.archive(db, user.household_id, user.id, tracker_id)
    await db.commit()
    return (await _outs(db, user, [t]))[0]


@router.post(
    "/{tracker_id}/restore", response_model=TrackerOut, dependencies=[Depends(require_csrf)]
)
async def restore(
    tracker_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TrackerOut:
    t = await service.restore(db, user.household_id, user.id, tracker_id)
    await db.commit()
    return (await _outs(db, user, [t]))[0]


@router.delete(
    "/{tracker_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def delete(
    tracker_id: uuid.UUID,
    show_in_expenses: bool = True,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    """Delete a tracker and its categories when nothing uses them (409: archive it instead).
    Its own accounts are freed first, shown in Expenses again unless `show_in_expenses=false`."""
    await service.delete(
        db, user.household_id, user.id, tracker_id, show_in_expenses=show_in_expenses
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{tracker_id}/categories",
    response_model=CategoryOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def add_category(
    tracker_id: uuid.UUID,
    body: TrackerCategoryIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> CategoryOut:
    cat = await service.add_category(
        db, user.household_id, user.id, tracker_id, **body.model_dump(exclude={"tracker_id"})
    )
    await db.commit()
    return categories.category_out(cat)


@router.get("/{tracker_id}/accounts/{account_id}/preview", response_model=AccountPreviewOut)
async def preview_account(
    tracker_id: uuid.UUID,
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> AccountPreviewOut:
    """What giving the account to this tracker would clear: entries in other categories."""
    return AccountPreviewOut(
        to_clear=await service.preview_account(db, user.household_id, tracker_id, account_id)
    )


@router.post(
    "/{tracker_id}/accounts",
    response_model=TrackerOut,
    dependencies=[Depends(require_csrf)],
)
async def add_account(
    tracker_id: uuid.UUID,
    body: TrackerAccountIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TrackerOut:
    await service.add_account(db, user.household_id, user.id, tracker_id, body.account_id)
    await db.commit()
    t = await service.get(db, user.household_id, tracker_id)
    return (await _outs(db, user, [t]))[0]


@router.delete(
    "/{tracker_id}/accounts/{account_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def remove_account(
    tracker_id: uuid.UUID,
    account_id: uuid.UUID,
    show_in_expenses: bool = True,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await service.remove_account(
        db,
        user.household_id,
        user.id,
        tracker_id,
        account_id,
        show_in_expenses=show_in_expenses,
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{tracker_id}/figures", response_model=TrackerFiguresOut)
async def tracker_figures(
    tracker_id: uuid.UUID,
    period: str = Query("all", pattern=PERIOD_PATTERN),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> TrackerFiguresOut:
    """A tracker's totals and chart series for All time or a counts-in year. An archived
    tracker still answers."""
    t = await service.get(db, user.household_id, tracker_id)
    return await figures.build(db, user.household_id, t, period)


@router.get("/{tracker_id}/bring-in/{category_id}", response_model=BringInPreviewOut)
async def preview_bring_in(
    tracker_id: uuid.UUID,
    category_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> BringInPreviewOut:
    """How many entries and rules bringing a household category into the tracker would move."""
    p = await service.preview_bring_in(db, user.household_id, tracker_id, category_id)
    return BringInPreviewOut(entries=p.entries, rules=p.rules)


@router.post(
    "/{tracker_id}/bring-in",
    response_model=CategoryOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def bring_in(
    tracker_id: uuid.UUID,
    body: BringInIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> CategoryOut:
    cat = await service.bring_in(
        db,
        user.household_id,
        user.id,
        tracker_id,
        body.category_id,
        keep_counting=body.keep_counting,
    )
    await db.commit()
    return categories.category_out(cat)
