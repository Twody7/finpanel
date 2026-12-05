from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import CountedIn, OwnCounted, TrackerFacts
from finpanel.modules.banking import service as banking_service
from finpanel.modules.categories import service as categories_service
from finpanel.modules.trackers.models import Tracker


async def build(session: AsyncSession, household_id: uuid.UUID) -> TrackerFacts:
    """Which categories and accounts belong to which tracker, and what counts in Expenses.

    Archived trackers count as set: their entries stay where they were counted.
    """
    trackers = (
        await session.execute(
            select(Tracker)
            .where(Tracker.household_id == household_id)
            .order_by(Tracker.sort_order, Tracker.created_at)
        )
    ).scalars()
    by_id = {t.id: t for t in trackers}
    category_tracker: dict[uuid.UUID, uuid.UUID] = {}
    uncounted: set[uuid.UUID] = set()
    rollup: dict[uuid.UUID, uuid.UUID] = {}
    for category_id, tracker_id, kind in await categories_service.tracker_categories(session):
        tracker = by_id.get(tracker_id)
        if tracker is None:
            continue
        category_tracker[category_id] = tracker_id
        target = tracker.income_counted_in if kind == "income" else tracker.spending_counted_in
        if target is None:
            uncounted.add(category_id)
        else:
            rollup[category_id] = target
    account_tracker = {
        account_id: tracker_id
        for account_id, tracker_id in (
            await banking_service.tracker_accounts(session, household_id)
        ).items()
        if tracker_id in by_id
    }
    own_counted: dict[uuid.UUID, OwnCounted] = {}
    for account_id, tracker_id in account_tracker.items():
        tracker = by_id[tracker_id]
        if tracker.kind == "in":
            own_counted[account_id] = OwnCounted(
                tracker.income_counted_in, tracker.income_counted_in
            )
        elif tracker.kind == "out":
            own_counted[account_id] = OwnCounted(
                tracker.spending_counted_in, tracker.spending_counted_in
            )
        else:
            own_counted[account_id] = OwnCounted(
                tracker.income_counted_in, tracker.spending_counted_in
            )
    counted_in: dict[uuid.UUID, list[CountedIn]] = {}
    for t in by_id.values():
        if t.income_counted_in is not None:
            counted_in.setdefault(t.income_counted_in, []).append(CountedIn(t.name, "income"))
        if t.spending_counted_in is not None:
            counted_in.setdefault(t.spending_counted_in, []).append(CountedIn(t.name, "spending"))
    return TrackerFacts(
        category_tracker=category_tracker,
        account_tracker=account_tracker,
        uncounted=frozenset(uncounted),
        rollup=rollup,
        own_counted=own_counted,
        kinds={t.id: t.kind for t in by_id.values()},
        counted_in={k: tuple(v) for k, v in counted_in.items()},
        totals=frozenset(t.id for t in by_id.values() if t.follow_by == "total"),
    )
