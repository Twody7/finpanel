from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.modules.auth.models import User
from finpanel.modules.household import service as household_service
from finpanel.modules.plan import accounts
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.descriptors import ROUNDING_KEY
from finpanel.modules.plan.schemas import PlanAccountIn, PlanSettingsOut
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
