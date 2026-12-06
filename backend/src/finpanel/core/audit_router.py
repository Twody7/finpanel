from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.db import get_session
from finpanel.core.deps import current_user
from finpanel.modules.auth.models import User

router = APIRouter(prefix="/audit", tags=["audit"])


class AuditOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    actor_user_id: uuid.UUID | None
    # The actor's username: a live person's, else the one kept when they were removed.
    actor_username: str | None
    # An actor with no user row any more (removed, or gone with the host's reset-account).
    actor_removed: bool
    action: str
    target_type: str
    target_id: str | None
    metadata: dict[str, Any]
    ip: str | None


class AuditPage(BaseModel):
    items: list[AuditOut]
    total: int


def _like_prefix(value: str) -> str:
    """Escape `%` and `_` so a typed filter matches literally, then anchor as a prefix."""
    escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"{escaped}%"


@router.get("", response_model=AuditPage)
async def list_audit(
    action: str | None = None,
    actor: uuid.UUID | None = None,
    from_: datetime | None = Query(default=None, alias="from"),
    to: datetime | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0, le=10_000_000),
    _: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> AuditPage:
    q = select(AuditLog)
    if action:
        # Prefix, case-insensitive: "login" matches "login.success" and "login.failure";
        # the full dotted action still matches exactly. On PostgreSQL, `ilike` never uses a
        # plain btree index (even `like 'prefix%'` needs `text_pattern_ops` or a C collation
        # to do that) - audit log volume doesn't warrant one, but a leading wildcard would
        # have ruled it out even as a future option.
        q = q.where(AuditLog.action.ilike(_like_prefix(action), escape="\\"))
    if actor:
        q = q.where(AuditLog.actor_user_id == actor)
    if from_:
        q = q.where(AuditLog.created_at >= from_)
    if to:
        q = q.where(AuditLog.created_at <= to)
    total = (await db.execute(select(func.count()).select_from(q.subquery()))).scalar_one()
    page = (
        await db.execute(
            q.add_columns(User.username)
            .outerjoin(User, User.id == AuditLog.actor_user_id)
            .order_by(AuditLog.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
    ).all()
    gone = {str(r.actor_user_id) for r, name in page if r.actor_user_id and name is None}
    kept = await _removed_usernames(db, gone) if gone else {}
    items = []
    for r, name in page:
        removed = r.actor_user_id is not None and name is None
        items.append(
            AuditOut(
                id=r.id,
                created_at=r.created_at,
                actor_user_id=r.actor_user_id,
                actor_username=kept.get(str(r.actor_user_id)) if removed else name,
                actor_removed=removed,
                action=r.action,
                target_type=r.target_type,
                target_id=r.target_id,
                metadata=r.metadata_,
                ip=str(r.ip) if r.ip else None,
            )
        )
    return AuditPage(items=items, total=total)


async def _removed_usernames(db: AsyncSession, user_ids: set[str]) -> dict[str, str]:
    """The usernames `user.removed` kept for these ids: one query for the whole page."""
    found = await db.execute(
        select(AuditLog.target_id, AuditLog.metadata_["username"].astext).where(
            AuditLog.action == "user.removed",
            AuditLog.target_type == "user",
            AuditLog.target_id.in_(user_ids),
        )
    )
    return {target: name for target, name in found.all() if target and name}
