from __future__ import annotations

import uuid
from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.modules.auth.models import User
from finpanel.modules.expenses.schemas import MONTH_PATTERN
from finpanel.modules.household import service as household_service
from finpanel.modules.plan import accounts, closing, matching, months, service
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.descriptors import ROUNDING_KEY
from finpanel.modules.plan.schemas import (
    ConfirmIn,
    EverydayCashOut,
    LineIn,
    OneOffIn,
    OneOffPatch,
    PlanAccountIn,
    PlanCurrentOut,
    PlanOut,
    PlanSettingsOut,
    TransferStateIn,
)
from finpanel.modules.settings.service import SettingsService

router = APIRouter(prefix="/plan", tags=["plan"])


async def context(
    db: AsyncSession = Depends(get_session),
    settings: SettingsService = Depends(settings_service),
) -> Ctx:
    household = await household_service.require_household(db)
    return Ctx(
        today=date.today(),
        currency=household.base_currency,
        rounding=await settings.get(ROUNDING_KEY),
    )


@router.get("/settings", response_model=PlanSettingsOut)
async def get_settings(
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanSettingsOut:
    return await accounts.settings(
        db, user.household_id, currency=ctx.currency, rounding=ctx.rounding, today=ctx.today
    )


@router.put(
    "/settings/accounts/{account_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def put_account(
    account_id: uuid.UUID,
    body: PlanAccountIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> Response:
    await accounts.set_role(db, user.id, user.household_id, account_id, body, currency=ctx.currency)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/settings/accounts/{account_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def delete_account(
    account_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await accounts.remove_role(db, user.id, user.household_id, account_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


Month = Annotated[str, Path(pattern=MONTH_PATTERN)]


async def _view(db: AsyncSession, user: User, month: str, ctx: Ctx) -> PlanOut:
    out = await service.get_plan(db, user.household_id, months.first(month), ctx)
    await db.commit()  # matching (Task 7) may have ticked lines while reading
    return out


@router.get("/current", response_model=PlanCurrentOut)
async def get_current(
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanCurrentOut:
    out = await service.current(db, user.household_id, ctx)
    await db.commit()
    return out


# Before "/{month}": that route would otherwise take "everyday" as a month and answer 422.
@router.get("/everyday", response_model=EverydayCashOut)
async def get_everyday(
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> EverydayCashOut:
    return await accounts.everyday_cash(db, user.household_id, currency=ctx.currency)


@router.get("/{month}", response_model=PlanOut)
async def get_plan(
    month: Month,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    return await _view(db, user, month, ctx)


@router.post("/{month}/start-anyway", response_model=PlanOut, dependencies=[Depends(require_csrf)])
async def start_anyway(
    month: Month,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.start_anyway(db, user.id, user.household_id, months.first(month), ctx)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.post("/{month}/confirm", response_model=PlanOut, dependencies=[Depends(require_csrf)])
async def confirm(
    month: Month,
    body: ConfirmIn | None = None,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.confirm(
        db,
        user.id,
        user.household_id,
        months.first(month),
        ctx,
        acknowledge_open_previous=bool(body and body.acknowledge_open_previous),
    )
    await db.commit()
    return await _view(db, user, month, ctx)


@router.post("/{month}/reopen", response_model=PlanOut, dependencies=[Depends(require_csrf)])
async def reopen(
    month: Month,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.reopen(db, user.id, user.household_id, months.first(month), ctx)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.post("/{month}/close", response_model=PlanOut, dependencies=[Depends(require_csrf)])
async def close(
    month: Month,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await closing.close_month(db, user.id, user.household_id, months.first(month), ctx, again=False)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.post("/{month}/reclose", response_model=PlanOut, dependencies=[Depends(require_csrf)])
async def reclose(
    month: Month,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await closing.close_month(db, user.id, user.household_id, months.first(month), ctx, again=True)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.put(
    "/{month}/lines/{rule_id}", response_model=PlanOut, dependencies=[Depends(require_csrf)]
)
async def put_line(
    month: Month,
    rule_id: uuid.UUID,
    body: LineIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.set_line(db, user.id, user.household_id, months.first(month), rule_id, body, ctx)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.post("/{month}/one-offs", response_model=PlanOut, dependencies=[Depends(require_csrf)])
async def add_one_off(
    month: Month,
    body: OneOffIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.add_one_off(db, user.id, user.household_id, months.first(month), body, ctx)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.patch(
    "/{month}/one-offs/{line_id}", response_model=PlanOut, dependencies=[Depends(require_csrf)]
)
async def patch_one_off(
    month: Month,
    line_id: uuid.UUID,
    body: OneOffPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.update_one_off(
        db, user.id, user.household_id, months.first(month), line_id, body, ctx
    )
    await db.commit()
    return await _view(db, user, month, ctx)


@router.delete(
    "/{month}/one-offs/{line_id}", response_model=PlanOut, dependencies=[Depends(require_csrf)]
)
async def delete_one_off(
    month: Month,
    line_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await service.delete_one_off(db, user.id, user.household_id, months.first(month), line_id, ctx)
    await db.commit()
    return await _view(db, user, month, ctx)


@router.patch(
    "/{month}/transfers/{transfer_id}", response_model=PlanOut, dependencies=[Depends(require_csrf)]
)
async def patch_transfer(
    month: Month,
    transfer_id: uuid.UUID,
    body: TransferStateIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await matching.set_state(
        db, user.id, user.household_id, months.first(month), transfer_id, body.state
    )
    await db.commit()
    return await _view(db, user, month, ctx)


@router.post(
    "/{month}/transfers/{transfer_id}/record-balance",
    response_model=PlanOut,
    dependencies=[Depends(require_csrf)],
)
async def record_balance(
    month: Month,
    transfer_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    ctx: Ctx = Depends(context),
) -> PlanOut:
    await matching.record_balance(db, user.id, user.household_id, months.first(month), transfer_id)
    await db.commit()
    return await _view(db, user, month, ctx)
