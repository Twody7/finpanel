from __future__ import annotations

import uuid
from datetime import date

from fastapi import APIRouter, Depends, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.expenses import linking, rules
from finpanel.modules.expenses.rules import month_bounds
from finpanel.modules.expenses.schemas import (
    MONTH_PATTERN,
    BillLinkIn,
    BillLinkOut,
    BillLinkUndo,
    PlannedBillIn,
    PlannedBillOut,
    PlannedBillPatch,
    RuleIn,
    RuleOut,
    RulePatch,
    RulePreviewIn,
    RulePreviewOut,
    RuleSavedOut,
    TransactionOut,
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
    return rules.saved_out(rule, applied, years)


@router.get("/bills", response_model=list[PlannedBillOut])
async def list_bills(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[PlannedBillOut]:
    return await rules.planned_bills(db, user.household_id)


@router.post(
    "/bills",
    response_model=PlannedBillOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def create_bill(
    body: PlannedBillIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> PlannedBillOut:
    bill = await rules.create_planned_bill(db, user.household_id, user.id, body)
    await db.commit()
    return bill


@router.patch(
    "/bills/{bill_id}", response_model=PlannedBillOut, dependencies=[Depends(require_csrf)]
)
async def patch_bill(
    bill_id: uuid.UUID,
    body: PlannedBillPatch,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> PlannedBillOut:
    bill = await rules.update_planned_bill(db, user.household_id, user.id, bill_id, body)
    await db.commit()
    return bill


@router.get("/bills/{bill_id}/candidates", response_model=list[TransactionOut])
async def bill_candidates(
    bill_id: uuid.UUID,
    month: str = Query(pattern=MONTH_PATTERN),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> list[TransactionOut]:
    return await linking.candidates(db, user.household_id, bill_id, month_bounds(month)[0])


@router.post(
    "/bills/{bill_id}/link", response_model=BillLinkOut, dependencies=[Depends(require_csrf)]
)
async def link_bill(
    bill_id: uuid.UUID,
    body: BillLinkIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> BillLinkOut:
    linked = await linking.link(db, user.household_id, user.id, bill_id, body)
    await db.commit()
    return linked


@router.post(
    "/bills/unlink",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def unlink_bill(
    body: BillLinkUndo,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await linking.unlink(db, user.household_id, user.id, body)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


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
    return rules.saved_out(rule, applied, years)


@router.delete(
    "/{rule_id}", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def delete(
    rule_id: uuid.UUID, user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> Response:
    await rules.delete_rule(db, user.household_id, user.id, rule_id)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
