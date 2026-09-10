from __future__ import annotations

import uuid
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.categories.models import Category

# (name, emoji, kind, is_utility) — mirrors the household's existing spreadsheet categories.
DEFAULT_CATEGORIES: list[tuple[str, str, str, bool]] = [
    ("Rent", "🏠", "expense", False),
    ("Internet", "🌐", "expense", False),
    ("Gifts", "🎁", "expense", False),
    ("Transport", "🚗", "expense", False),
    ("Cash withdrawals", "🏧", "expense", False),
    ("Shopping", "🛒", "expense", False),
    ("Child", "👶", "expense", False),
    ("Child health", "🩺", "expense", False),
    ("Health", "❤️‍🩹", "expense", False),
    ("Holidays & leisure", "🏖️", "expense", False),
    ("Taxes", "🧾", "expense", False),
    ("Food", "🍽️", "expense", False),
    ("Electricity", "⚡", "expense", True),
    ("Water", "💧", "expense", True),
    ("Gas", "🔥", "expense", True),
    ("Salary", "💼", "income", False),
]


async def list_categories(session: AsyncSession, include_archived: bool = False) -> list[Category]:
    q = select(Category)
    if not include_archived:
        q = q.where(Category.archived_at.is_(None))
    return list(
        (await session.execute(q.order_by(Category.sort_order, Category.created_at))).scalars()
    )


async def _check_name_free(
    session: AsyncSession, household_id: uuid.UUID, name: str, exclude: uuid.UUID | None
) -> None:
    """Raise Conflict when another category (active or archived) already uses `name`.

    Archived categories vanish from the default list, so a plain "already exists" left users
    staring at a name they could not see; the message says where it went instead.
    """
    q = select(Category).where(
        Category.household_id == household_id, func.lower(Category.name) == name.strip().lower()
    )
    if exclude is not None:
        q = q.where(Category.id != exclude)
    other = (await session.execute(q)).scalars().first()
    if other is None:
        return
    if other.archived_at is not None:
        raise Conflict(f"A category named '{other.name}' is archived; restore it instead")
    raise Conflict(f"A category named '{other.name}' already exists")


async def create_category(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    *,
    name: str,
    emoji: str,
    kind: str,
    is_utility: bool,
) -> Category:
    await _check_name_free(session, household_id, name, None)
    cat = Category(
        household_id=household_id,
        name=name.strip(),
        emoji=emoji,
        kind=kind,
        is_utility=is_utility,
        sort_order=await _next_sort_order(session),
    )
    session.add(cat)
    await audit(
        session,
        "category.created",
        actor_user_id=actor_id,
        target_type="category",
        target_id=str(cat.id),
        metadata={"name": cat.name},
    )
    await session.flush()
    return cat


async def _next_sort_order(session: AsyncSession) -> int:
    max_order = (
        await session.execute(select(func.coalesce(func.max(Category.sort_order), -1)))
    ).scalar_one()
    return int(max_order) + 1


async def seed_defaults(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID
) -> list[Category]:
    existing = await list_categories(session, include_archived=True)
    if existing:
        return [c for c in existing if c.archived_at is None]
    for name, emoji, kind, util in DEFAULT_CATEGORIES:
        await create_category(
            session, household_id, actor_id, name=name, emoji=emoji, kind=kind, is_utility=util
        )
    return await list_categories(session)


async def _get(session: AsyncSession, id_: uuid.UUID) -> Category:
    cat = await session.get(Category, id_)
    if cat is None:
        raise NotFound("Category not found")
    return cat


async def update_category(
    session: AsyncSession, actor_id: uuid.UUID, id_: uuid.UUID, **fields: object
) -> Category:
    cat = await _get(session, id_)
    name = fields.get("name")
    if isinstance(name, str):
        await _check_name_free(session, cat.household_id, name, exclude=cat.id)
    for k, v in fields.items():
        if v is not None:
            setattr(cat, k, v.strip() if isinstance(v, str) and k == "name" else v)
    await audit(
        session,
        "category.updated",
        actor_user_id=actor_id,
        target_type="category",
        target_id=str(cat.id),
        metadata={"fields": sorted(k for k, v in fields.items() if v is not None)},
    )
    await session.flush()
    return cat


async def archive_category(session: AsyncSession, actor_id: uuid.UUID, id_: uuid.UUID) -> None:
    cat = await _get(session, id_)
    cat.archived_at = datetime.now(UTC)
    await audit(
        session,
        "category.archived",
        actor_user_id=actor_id,
        target_type="category",
        target_id=str(cat.id),
        metadata={},
    )
    await session.flush()


async def restore_category(session: AsyncSession, actor_id: uuid.UUID, id_: uuid.UUID) -> Category:
    """Bring an archived category back to the position it had when archived. No-op when active.

    Archiving leaves sort_order untouched, so it still says where the category sat; the active
    ones are renumbered around it (clamped to the end if the list has since shrunk).
    """
    cat = await _get(session, id_)
    if cat.archived_at is None:
        return cat
    active = await list_categories(session)
    active.insert(min(cat.sort_order, len(active)), cat)
    for i, c in enumerate(active):
        c.sort_order = i
    cat.archived_at = None
    await audit(
        session,
        "category.restored",
        actor_user_id=actor_id,
        target_type="category",
        target_id=str(cat.id),
        metadata={},
    )
    await session.flush()
    return cat


async def reorder(session: AsyncSession, actor_id: uuid.UUID, ordered_ids: list[uuid.UUID]) -> None:
    cats = {c.id: c for c in await list_categories(session)}
    if len(ordered_ids) != len(cats) or set(ordered_ids) != set(cats):
        raise Conflict("Order must contain every active category exactly once")
    for i, id_ in enumerate(ordered_ids):
        cats[id_].sort_order = i
    await audit(
        session,
        "category.reordered",
        actor_user_id=actor_id,
        target_type="category",
        target_id=None,
        metadata={},
    )
    await session.flush()
