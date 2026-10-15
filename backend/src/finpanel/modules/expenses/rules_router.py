from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.expenses import rules
from finpanel.modules.expenses.schemas import (
    RuleIn,
    RuleOut,
    RulePatch,
    RulePreviewIn,
    RulePreviewOut,
    RuleSavedOut,
    RuleSavedYear,
)

router = APIRouter(prefix="/rules", tags=["rules"])


@router.get("", response_model=list[RuleOut])
async def list_(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[RuleOut]:
    return await rules.list_rules(db, user.household_id, today=date.today())


@router.post(
    "",
    response_model=RuleSavedOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def create(
    body: RuleIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> RuleSavedOut:
    rule, applied = await rules.create_rule(db, user.household_id, user.id, body)
    years = await rules.saved_years(db, user.household_id, rule.id, applied)
    await db.commit()
    return _saved(rule, applied, years)


@router.post("/preview", response_model=RulePreviewOut, dependencies=[Depends(require_csrf)])
async def preview(
    body: RulePreviewIn, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> RulePreviewOut:
    return await rules.preview(db, user.household_id, body, today=date.today())


@router.patch("/{rule_id}", response_model=RuleSavedOut, dependencies=[Depends(require_csrf)])
async def patch(
    rule_id: uuid.UUID,
    body: RulePatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> RuleSavedOut:
    rule, applied = await rules.update_rule(db, user.household_id, user.id, rule_id, body)
    years = await rules.saved_years(db, user.household_id, rule.id, applied)
    await db.commit()
    return _saved(rule, applied, years)


@router.delete(
    "/{rule_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def delete(
    rule_id: uuid.UUID, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> Response:
    await rules.delete_rule(db, user.household_id, user.id, rule_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _saved(rule: RuleOut, applied: rules.AppliedIds, years: list[RuleSavedYear]) -> RuleSavedOut:
    return RuleSavedOut(
        rule=rule,
        applied=applied.newly_sorted,
        adopted=len(applied.adopted),
        applied_ids=list(applied),
        years=years,
    )
