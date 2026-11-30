from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import Column, ColumnElement, func, select, union
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.core.registry import tracker_facts
from finpanel.modules.categories.models import Category as Category
from finpanel.modules.categories.schemas import CategoryOut

# (name, emoji, kind, is_utility) — a generic starter set the setup wizard offers; every
# household renames, reorders, archives or adds to it from there.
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


def _scope(tracker_id: uuid.UUID | None) -> ColumnElement[bool]:
    return (
        Category.tracker_id.is_(None) if tracker_id is None else Category.tracker_id == tracker_id
    )


async def list_categories(
    session: AsyncSession,
    include_archived: bool = False,
    *,
    trackers: Literal["none", "all"] | uuid.UUID = "none",
) -> list[Category]:
    """The household's categories. `trackers` picks the scope: "none" (the default) only the
    household's own, "all" those and every tracker's, a UUID only that tracker's."""
    q = select(Category)
    if trackers == "none":
        q = q.where(Category.tracker_id.is_(None))
    elif isinstance(trackers, uuid.UUID):
        q = q.where(Category.tracker_id == trackers)
    if not include_archived:
        q = q.where(Category.archived_at.is_(None))
    return list(
        (await session.execute(q.order_by(Category.sort_order, Category.created_at))).scalars()
    )


async def tracker_categories(session: AsyncSession) -> list[tuple[uuid.UUID, uuid.UUID, str]]:
    """Every tracker category, archived too: (id, tracker_id, kind)."""
    rows = await session.execute(
        select(Category.id, Category.tracker_id, Category.kind).where(
            Category.tracker_id.is_not(None)
        )
    )
    return [(cid, tid, kind) for cid, tid, kind in rows.all() if tid is not None]


async def _check_name_free(
    session: AsyncSession,
    household_id: uuid.UUID,
    name: str,
    exclude: uuid.UUID | None,
    tracker_id: uuid.UUID | None = None,
) -> None:
    """Raise Conflict when another category (active or archived) already uses `name`.

    Archived categories vanish from the default list, so a plain "already exists" left users
    staring at a name they could not see; the message says where it went instead.
    """
    q = select(Category).where(
        Category.household_id == household_id,
        _scope(tracker_id),
        func.lower(Category.name) == name.strip().lower(),
    )
    if exclude is not None:
        q = q.where(Category.id != exclude)
    other = (await session.execute(q)).scalars().first()
    if other is None:
        return
    if other.archived_at is not None:
        raise Conflict(f"A category named '{other.name}' is archived; restore it instead")
    raise Conflict(f"A category named '{other.name}' already exists")


def _check_utility_kind(kind: str, is_utility: bool) -> None:
    if is_utility and kind == "income":
        raise Conflict("Only expense categories can be utilities")


async def _check_tracker_fit(
    session: AsyncSession,
    household_id: uuid.UUID,
    tracker_id: uuid.UUID | None,
    kind: str,
    is_utility: bool,
) -> None:
    """A tracker category's kind fits its tracker, and it is never a utility."""
    if tracker_id is None:
        return
    tracker_kind = (await tracker_facts.get(session, household_id)).kinds.get(tracker_id)
    if tracker_kind is None:
        raise NotFound("Tracker not found")
    if is_utility:
        raise Conflict("A tracker's categories can't be utilities")
    if tracker_kind == "in" and kind != "income":
        raise Conflict("A money-in tracker takes income categories only")
    if tracker_kind == "out" and kind != "expense":
        raise Conflict("A money-out tracker takes expense categories only")


async def _check_not_counted_in(session: AsyncSession, cat: Category) -> None:
    """A household category a tracker side counts under stays an active, non-utility one of
    its kind: the tracker is changed first."""
    if cat.tracker_id is not None:
        return
    sides = (await tracker_facts.get(session, cat.household_id)).counted_in.get(cat.id)
    if sides:
        first = sides[0]
        raise Conflict(
            f"{first.tracker_name}'s {first.side} counts under '{cat.name}': "
            "change that in Admin → Trackers first"
        )


async def create_category(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    *,
    name: str,
    emoji: str,
    kind: str,
    is_utility: bool,
    unit: str | None = None,
    tracker_id: uuid.UUID | None = None,
) -> Category:
    _check_utility_kind(kind, is_utility)
    await _check_tracker_fit(session, household_id, tracker_id, kind, is_utility)
    await _check_name_free(session, household_id, name, None, tracker_id)
    cat = Category(
        household_id=household_id,
        name=name.strip(),
        emoji=emoji,
        kind=kind,
        is_utility=is_utility,
        unit=unit,
        tracker_id=tracker_id,
        sort_order=await _next_sort_order(session, tracker_id),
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


def category_out(c: Category, used: set[uuid.UUID] | None = None) -> CategoryOut:
    """A category as the API answers it; `in_use` when `used` (from `used_ids`) holds it."""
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


async def _next_sort_order(session: AsyncSession, tracker_id: uuid.UUID | None = None) -> int:
    max_order = (
        await session.execute(
            select(func.coalesce(func.max(Category.sort_order), -1)).where(_scope(tracker_id))
        )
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


async def get_for_household(
    session: AsyncSession, household_id: uuid.UUID, id_: uuid.UUID
) -> Category:
    """The household's own category, archived or not; anyone else's is a NotFound."""
    cat = await session.get(Category, id_)
    if cat is None or cat.household_id != household_id:
        raise NotFound("Category not found")
    return cat


async def update_category(
    session: AsyncSession, actor_id: uuid.UUID, id_: uuid.UUID, **fields: object
) -> Category:
    cat = await _get(session, id_)
    name = fields.get("name")
    if isinstance(name, str):
        await _check_name_free(session, cat.household_id, name, cat.id, cat.tracker_id)
    kind = fields.get("kind")
    util = fields.get("is_utility")
    new_kind = kind if isinstance(kind, str) else cat.kind
    new_util = util if isinstance(util, bool) else cat.is_utility
    _check_utility_kind(new_kind, new_util)
    await _check_tracker_fit(session, cat.household_id, cat.tracker_id, new_kind, new_util)
    if new_kind != cat.kind or (new_util and not cat.is_utility):
        await _check_not_counted_in(session, cat)
    for k, v in fields.items():
        if v is not None or k == "unit":
            setattr(cat, k, v.strip() if isinstance(v, str) and k == "name" else v)
    await audit(
        session,
        "category.updated",
        actor_user_id=actor_id,
        target_type="category",
        target_id=str(cat.id),
        metadata={"fields": sorted(k for k, v in fields.items() if v is not None or k == "unit")},
    )
    await session.flush()
    return cat


def _references() -> list[Column[uuid.UUID]]:
    """Every column that points at a category, read from the schema's own foreign keys.

    Categories never import another module's models; this finds transactions, rule options
    and imported totals (and anything added later) without knowing they exist.
    """
    target = Category.__table__.c.id
    return [
        fk.parent
        for table in Category.metadata.tables.values()
        for fk in table.foreign_keys
        if fk.column is target
    ]


async def used_ids(session: AsyncSession) -> set[uuid.UUID]:
    """Categories something still points at: these can be archived, never deleted."""
    columns = _references()
    if not columns:
        return set()
    stmt = union(*(select(c).where(c.is_not(None)) for c in columns))
    return {row[0] for row in (await session.execute(stmt)).all()}


async def delete_category(session: AsyncSession, actor_id: uuid.UUID, id_: uuid.UUID) -> None:
    """Remove a category nothing uses. One in use is refused: archiving keeps its history."""
    cat = await _get(session, id_)
    if id_ in await used_ids(session):
        raise Conflict(
            f"'{cat.name}' is used by transactions, rules, imported totals, utility readings "
            "or a tracker's counting; archive it instead"
        )
    await session.delete(cat)
    await audit(
        session,
        "category.deleted",
        actor_user_id=actor_id,
        target_type="category",
        target_id=str(id_),
        metadata={},
    )
    await session.flush()


async def delete_for_tracker(
    session: AsyncSession, actor_id: uuid.UUID, tracker_id: uuid.UUID
) -> None:
    """Remove every category of a tracker, archived too. The caller has checked none is used."""
    for cat in await list_categories(session, include_archived=True, trackers=tracker_id):
        await session.delete(cat)
        await audit(
            session,
            "category.deleted",
            actor_user_id=actor_id,
            target_type="category",
            target_id=str(cat.id),
            metadata={"tracker_id": str(tracker_id)},
        )
    await session.flush()


async def archive_category(session: AsyncSession, actor_id: uuid.UUID, id_: uuid.UUID) -> None:
    cat = await _get(session, id_)
    await _check_not_counted_in(session, cat)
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
    active = await list_categories(session, trackers=cat.tracker_id or "none")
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


async def reorder(
    session: AsyncSession,
    actor_id: uuid.UUID,
    ordered_ids: list[uuid.UUID],
    *,
    tracker_id: uuid.UUID | None = None,
) -> None:
    """Reorder the active categories of one scope: the household's, or one tracker's."""
    cats = {c.id: c for c in await list_categories(session, trackers=tracker_id or "none")}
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
