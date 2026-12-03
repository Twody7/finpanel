from __future__ import annotations

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import rules as expense_rules
from finpanel.modules.trackers.models import Tracker

_UNSET: object = object()


async def get(session: AsyncSession, household_id: uuid.UUID, id_: uuid.UUID) -> Tracker:
    t = await session.get(Tracker, id_)
    if t is None or t.household_id != household_id:
        raise NotFound("Tracker not found")
    return t


async def _active(session: AsyncSession, household_id: uuid.UUID) -> list[Tracker]:
    q = (
        select(Tracker)
        .where(Tracker.household_id == household_id, Tracker.archived_at.is_(None))
        .order_by(Tracker.sort_order, Tracker.created_at)
    )
    return list((await session.execute(q)).scalars())


async def list_trackers(
    session: AsyncSession, household_id: uuid.UUID, include_archived: bool = False
) -> list[Tracker]:
    q = select(Tracker).where(Tracker.household_id == household_id)
    if not include_archived:
        q = q.where(Tracker.archived_at.is_(None))
    return list(
        (await session.execute(q.order_by(Tracker.sort_order, Tracker.created_at))).scalars()
    )


async def _check_name_free(
    session: AsyncSession, household_id: uuid.UUID, name: str, exclude: uuid.UUID | None
) -> None:
    q = select(Tracker).where(
        Tracker.household_id == household_id, func.lower(Tracker.name) == name.strip().lower()
    )
    if exclude is not None:
        q = q.where(Tracker.id != exclude)
    other = (await session.execute(q)).scalars().first()
    if other is None:
        return
    if other.archived_at is not None:
        raise Conflict(f"A tracker named '{other.name}' is archived; restore it instead")
    raise Conflict(f"A tracker named '{other.name}' already exists")


async def create(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    *,
    name: str,
    kind: str,
    follow_by: str = "time",
) -> Tracker:
    await _check_name_free(session, household_id, name, None)
    top = (
        await session.execute(
            select(func.coalesce(func.max(Tracker.sort_order), -1)).where(
                Tracker.household_id == household_id
            )
        )
    ).scalar_one()
    t = Tracker(
        household_id=household_id,
        name=name.strip(),
        kind=kind,
        follow_by=follow_by,
        sort_order=int(top) + 1,
    )
    session.add(t)
    await session.flush()
    await audit(
        session,
        "tracker.created",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(t.id),
        metadata={"name": t.name, "kind": kind, "follow_by": follow_by},
    )
    return t


async def _check_counted_in(
    session: AsyncSession,
    household_id: uuid.UUID,
    category_id: uuid.UUID,
    side: str,
    kind: str,
) -> None:
    """A counted-in category is the household's own, active, not a utility, of the side's
    kind (income / expense), and the tracker's kind has that side."""
    label = "Income" if side == "income" else "Spending"
    has_side = kind in ("both", "in" if side == "income" else "out")
    if not has_side:
        raise Conflict(f"This tracker has no {side} side")
    try:
        cat = await categories.get_for_household(session, household_id, category_id)
    except NotFound:
        raise Conflict("That category doesn't exist") from None
    if cat.tracker_id is not None:
        raise Conflict(f"{label} can only count in one of the household's own categories")
    if cat.archived_at is not None:
        raise Conflict(f"'{cat.name}' is archived")
    if cat.is_utility:
        raise Conflict(f"'{cat.name}' is a utility category")
    want = "income" if side == "income" else "expense"
    if cat.kind != want:
        raise Conflict(f"{label} counts in {want} categories only")


async def update(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    id_: uuid.UUID,
    *,
    name: str | None = None,
    kind: str | None = None,
    follow_by: str | None = None,
    income_counted_in: uuid.UUID | None | object = _UNSET,
    spending_counted_in: uuid.UUID | None | object = _UNSET,
) -> Tracker:
    t = await get(session, household_id, id_)
    if name is not None:
        await _check_name_free(session, household_id, name, t.id)
    new_kind = kind or t.kind
    new_income = t.income_counted_in if income_counted_in is _UNSET else income_counted_in
    new_spending = t.spending_counted_in if spending_counted_in is _UNSET else spending_counted_in
    assert new_income is None or isinstance(new_income, uuid.UUID)
    assert new_spending is None or isinstance(new_spending, uuid.UUID)

    if kind is not None and kind != t.kind:
        dropped = {"in": "expense", "out": "income"}.get(kind)
        if dropped is not None:
            mine = await categories.list_categories(session, include_archived=True, trackers=t.id)
            if any(c.kind == dropped for c in mine):
                raise Conflict(
                    f"It has {dropped} categories; remove or archive them before changing its kind"
                )
        if kind == "in" and new_spending is not None:
            raise Conflict("Switch its spending off before making it a money-in tracker")
        if kind == "out" and new_income is not None:
            raise Conflict("Switch its income off before making it a money-out tracker")
    if income_counted_in is not _UNSET and new_income is not None:
        await _check_counted_in(session, household_id, new_income, "income", new_kind)
    if spending_counted_in is not _UNSET and new_spending is not None:
        await _check_counted_in(session, household_id, new_spending, "spending", new_kind)

    if name is not None:
        t.name = name.strip()
    t.kind = new_kind
    if follow_by is not None:
        t.follow_by = follow_by
    t.income_counted_in = new_income
    t.spending_counted_in = new_spending
    await audit(
        session,
        "tracker.updated",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(t.id),
        metadata={
            "fields": sorted(
                f
                for f, present in (
                    ("name", name is not None),
                    ("kind", kind is not None),
                    ("follow_by", follow_by is not None),
                    ("income_counted_in", income_counted_in is not _UNSET),
                    ("spending_counted_in", spending_counted_in is not _UNSET),
                )
                if present
            )
        },
    )
    try:
        await session.flush()
    except IntegrityError:  # a racing rename to the same name
        raise Conflict("A tracker with that name already exists") from None
    return t


async def before_owner_changed(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    new_owner: uuid.UUID | None,
) -> None:
    """A tracker's own account stays the household's (`account_owner_changing`)."""
    if new_owner is not None and account_id in await banking.tracker_accounts(
        session, household_id
    ):
        raise Conflict("This account belongs to a tracker: remove it from the tracker first")


async def archive(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, id_: uuid.UUID
) -> Tracker:
    t = await get(session, household_id, id_)
    if t.archived_at is None:
        t.archived_at = datetime.now(UTC)
        await audit(
            session,
            "tracker.archived",
            actor_user_id=actor_id,
            target_type="tracker",
            target_id=str(t.id),
            metadata={},
        )
        await session.flush()
    return t


async def restore(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, id_: uuid.UUID
) -> Tracker:
    """Back to the position it had when archived (sort_order is left alone by archiving; the
    active ones are renumbered around it, clamped to the end)."""
    t = await get(session, household_id, id_)
    if t.archived_at is None:
        return t
    active = await _active(session, household_id)
    active.insert(min(t.sort_order, len(active)), t)
    for i, other in enumerate(active):
        other.sort_order = i
    t.archived_at = None
    await audit(
        session,
        "tracker.restored",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(t.id),
        metadata={},
    )
    await session.flush()
    return t


async def delete(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    id_: uuid.UUID,
    *,
    show_in_expenses: bool = True,
) -> None:
    t = await get(session, household_id, id_)
    mine = await categories.list_categories(session, include_archived=True, trackers=t.id)
    used = await categories.used_ids(session)
    if any(c.id in used for c in mine):
        raise Conflict(f"'{t.name}' is used by transactions or rules; archive it instead")
    own = await _own_account_ids(session, household_id, t.id)
    ids = {c.id for c in mine}
    stray = 0
    for account_id in own:
        stray += await tx.count_dateless_untracked(session, household_id, account_id, ids)
    if stray == 1:
        raise Conflict(
            f"{t.name}'s accounts hold 1 entry without a date that is in none of its "
            "categories. Archive it instead, or give it a date first."
        )
    if stray:
        raise Conflict(
            f"{t.name}'s accounts hold {stray} entries without a date that are in none of its "
            "categories. Archive it instead, or give them a date first."
        )
    for account_id in own:
        await remove_account(
            session, household_id, actor_id, t.id, account_id, show_in_expenses=show_in_expenses
        )
    await categories.delete_for_tracker(session, actor_id, t.id)
    await session.delete(t)
    await audit(
        session,
        "tracker.deleted",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(id_),
        metadata={"name": t.name},
    )
    await session.flush()


async def reorder(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, ordered: list[uuid.UUID]
) -> None:
    active = {t.id: t for t in await _active(session, household_id)}
    if len(ordered) != len(active) or set(ordered) != set(active):
        raise Conflict("Order must contain every active tracker exactly once")
    for i, id_ in enumerate(ordered):
        active[id_].sort_order = i
    await audit(
        session,
        "tracker.reordered",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=None,
        metadata={},
    )
    await session.flush()


async def add_category(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    tracker_id: uuid.UUID,
    **fields: object,
) -> categories.Category:
    await get(session, household_id, tracker_id)
    return await categories.create_category(
        session,
        household_id,
        actor_id,
        tracker_id=tracker_id,
        **fields,  # type: ignore[arg-type]
    )


@dataclass(frozen=True)
class Undated:
    """Per tracker: its entries without a date (`count`, what its page lists under No date),
    and whether its own accounts hold one in none of its categories (`stray`)."""

    count: int = 0
    stray: bool = False


async def undated(
    session: AsyncSession,
    household_id: uuid.UUID,
    category_tracker: Mapping[uuid.UUID, uuid.UUID],
    account_tracker: Mapping[uuid.UUID, uuid.UUID],
) -> dict[uuid.UUID, Undated]:
    """Every tracker's entries without a date, in one query: an entry is its own account's
    tracker's, else its category's (`TrackerFacts.tracker_of`)."""
    out: dict[uuid.UUID, Undated] = {}
    for account_id, category_id, n in await tx.dateless_counts(session, household_id):
        own = account_tracker.get(account_id)
        mine = None if category_id is None else category_tracker.get(category_id)
        owner = own if own is not None else mine
        if owner is None:
            continue
        was = out.get(owner, Undated())
        out[owner] = Undated(was.count + n, was.stray or (own is not None and mine != own))
    return out


async def _own_account_ids(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID
) -> list[uuid.UUID]:
    owned = await banking.tracker_accounts(session, household_id)
    return [a for a, t in owned.items() if t == tracker_id]


async def _eligible_account(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID, account_id: uuid.UUID
) -> banking.Account:
    account = await banking.get_account(session, account_id, household_id)
    if account.tracker_id is not None and account.tracker_id != tracker_id:
        raise Conflict("This account belongs to another tracker: remove it from there first")
    eligible = {a.id for a in await banking.eligible_for_tracker(session, household_id, tracker_id)}
    if account.id not in eligible:
        raise Conflict("This account can't belong to a tracker")
    return account


async def _foreign_entries(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID, account_id: uuid.UUID
) -> list[uuid.UUID]:
    mine = {
        c.id
        for c in await categories.list_categories(
            session, include_archived=True, trackers=tracker_id
        )
    }
    return await tx.foreign_categorised_ids(
        session, household_id, account_id, lambda category_id: category_id in mine
    )


async def preview_account(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID, account_id: uuid.UUID
) -> int:
    """How many of the account's entries sit in a category outside this tracker."""
    await get(session, household_id, tracker_id)
    await _eligible_account(session, household_id, tracker_id, account_id)
    return len(await _foreign_entries(session, household_id, tracker_id, account_id))


async def add_account(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    tracker_id: uuid.UUID,
    account_id: uuid.UUID,
) -> None:
    """The account becomes the tracker's own: its entries in household categories lose them
    (they count in the tracker uncategorised; rules decide them again among the tracker's
    own), and it leaves Expenses. The same tracker again changes nothing."""
    await get(session, household_id, tracker_id)
    account = await _eligible_account(session, household_id, tracker_id, account_id)
    if account.tracker_id == tracker_id:
        return
    ids = await _foreign_entries(session, household_id, tracker_id, account.id)
    if ids:
        await tx.clear_outcome(session, household_id, ids)
    await banking.set_tracker(session, account, tracker_id)
    account.in_expenses = False
    await session.flush()
    if ids:
        await expense_rules.apply_rules(session, household_id, ids=ids)
    await audit(
        session,
        "tracker.account_added",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(tracker_id),
        metadata={"account_id": str(account.id), "cleared": len(ids)},
    )
    await session.flush()


async def _refuse_freeing_dateless(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID, account: banking.Account
) -> None:
    """Freed, the account's entries without a date in none of the tracker's categories would
    belong to no tracker: refused until each has a date or one of its categories."""
    t = await get(session, household_id, tracker_id)
    mine = await categories.list_categories(session, include_archived=True, trackers=t.id)
    stray = await tx.count_dateless_untracked(
        session, household_id, account.id, {c.id for c in mine}
    )
    if stray == 1:
        raise Conflict(
            f"{account.display_name} holds 1 entry without a date that is in none of "
            f"{t.name}'s categories. Removed, it would belong to no tracker: give it a date or "
            f"one of its categories first. It's under No date on {t.name}'s page."
        )
    if stray:
        raise Conflict(
            f"{account.display_name} holds {stray} entries without a date that are in none of "
            f"{t.name}'s categories. Removed, they would belong to no tracker: give each a date "
            f"or one of its categories first. They're under No date on {t.name}'s page."
        )


async def remove_account(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    tracker_id: uuid.UUID,
    account_id: uuid.UUID,
    *,
    show_in_expenses: bool = True,
) -> None:
    """Free the account; its entries keep their categories. By default it shows in Expenses
    again, so none of its entries goes missing."""
    account = await banking.get_account(session, account_id, household_id)
    if account.tracker_id != tracker_id:
        raise NotFound("That account doesn't belong to this tracker")
    await _refuse_freeing_dateless(session, household_id, tracker_id, account)
    await banking.set_tracker(session, account, None)
    await banking.set_in_expenses(session, account, show_in_expenses)
    await audit(
        session,
        "tracker.account_removed",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(tracker_id),
        metadata={"account_id": str(account.id), "show_in_expenses": show_in_expenses},
    )
    await session.flush()


class BringInPreview:
    def __init__(self, entries: int, rules: int) -> None:
        self.entries = entries
        self.rules = rules


async def _check_bring_in(
    session: AsyncSession, household_id: uuid.UUID, tracker: Tracker, category_id: uuid.UUID
) -> categories.Category:
    """A household category that can follow a tracker: its own, active, not a utility, not a
    tracker's and not already some tracker's counted-in, of a kind the tracker has and with
    a name the tracker doesn't use."""
    try:
        cat = await categories.get_for_household(session, household_id, category_id)
    except NotFound:
        raise Conflict("That category doesn't exist") from None
    if cat.tracker_id is not None:
        raise Conflict(f"'{cat.name}' already belongs to a tracker")
    if cat.archived_at is not None:
        raise Conflict(f"'{cat.name}' is archived")
    if cat.is_utility:
        raise Conflict(f"'{cat.name}' is a utility category")
    side = "income" if cat.kind == "income" else "spending"
    if tracker.kind not in ("both", "in" if side == "income" else "out"):
        raise Conflict(f"This tracker has no {side} side")
    for t in await list_trackers(session, household_id, include_archived=True):
        if category_id in (t.income_counted_in, t.spending_counted_in):
            raise Conflict(f"'{cat.name}' is already counted in the tracker '{t.name}'")
    mine = await categories.list_categories(session, include_archived=True, trackers=tracker.id)
    if any(c.name.strip().lower() == cat.name.strip().lower() for c in mine):
        raise Conflict(f"'{tracker.name}' already has a category named '{cat.name}'")
    return cat


async def preview_bring_in(
    session: AsyncSession, household_id: uuid.UUID, tracker_id: uuid.UUID, category_id: uuid.UUID
) -> BringInPreview:
    """What bringing the category in would move: its entries and the rules offering it."""
    t = await get(session, household_id, tracker_id)
    await _check_bring_in(session, household_id, t, category_id)
    return BringInPreview(
        await tx.count_category(session, household_id, category_id),
        await expense_rules.count_rules_offering(session, category_id),
    )


async def bring_in(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    tracker_id: uuid.UUID,
    category_id: uuid.UUID,
    *,
    keep_counting: bool = True,
) -> categories.Category:
    """Follow a household category under the tracker: a tracker category of the same name,
    emoji and kind takes its entries and rule options. The household category stays (imported
    totals, month closes) and, when kept counting and the side is off, becomes the side's
    counted-in so Expenses' figures don't move."""
    t = await get(session, household_id, tracker_id)
    cat = await _check_bring_in(session, household_id, t, category_id)
    new = await categories.create_category(
        session,
        household_id,
        actor_id,
        name=cat.name,
        emoji=cat.emoji,
        kind=cat.kind,
        is_utility=False,
        tracker_id=t.id,
    )
    entries = await tx.move_category(session, household_id, cat.id, new.id)
    rules = await expense_rules.move_category_options(session, cat.id, new.id)
    counted = False
    if keep_counting:
        side = "income_counted_in" if cat.kind == "income" else "spending_counted_in"
        if getattr(t, side) is None:
            setattr(t, side, cat.id)
            counted = True
    await audit(
        session,
        "tracker.category_brought_in",
        actor_user_id=actor_id,
        target_type="tracker",
        target_id=str(t.id),
        metadata={
            "from_category_id": str(cat.id),
            "category_id": str(new.id),
            "entries": entries,
            "rules": rules,
            "counted": counted,
        },
    )
    await session.flush()
    return new
