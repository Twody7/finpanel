from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict
from finpanel.modules.auth.models import User
from finpanel.modules.categories import service
from finpanel.modules.household.models import Household
from finpanel.modules.trackers.models import Tracker


async def _tracker(db: AsyncSession, household: Household, name: str, kind: str) -> Tracker:
    t = Tracker(household_id=household.id, name=name, kind=kind)
    db.add(t)
    await db.flush()
    return t


async def _make(
    db: AsyncSession,
    household: Household,
    user: User,
    name: str,
    kind: str = "expense",
    tracker_id: uuid.UUID | None = None,
) -> uuid.UUID:
    cat = await service.create_category(
        db,
        household.id,
        user.id,
        name=name,
        emoji="🧺",
        kind=kind,
        is_utility=False,
        tracker_id=tracker_id,
    )
    return cat.id


async def test_list_scopes(household: Household, user: User, db: AsyncSession) -> None:
    pottery = await _tracker(db, household, "Pottery stall", "both")
    cabin = await _tracker(db, household, "Cabin build", "out")
    own = await _make(db, household, user, "Groceries")
    clay = await _make(db, household, user, "Clay", tracker_id=pottery.id)
    wood = await _make(db, household, user, "Timber", tracker_id=cabin.id)

    assert {c.id for c in await service.list_categories(db)} == {own}
    assert {c.id for c in await service.list_categories(db, trackers="none")} == {own}
    assert {c.id for c in await service.list_categories(db, trackers="all")} == {own, clay, wood}
    assert {c.id for c in await service.list_categories(db, trackers=pottery.id)} == {clay}


async def test_same_name_in_another_scope(
    household: Household, user: User, db: AsyncSession
) -> None:
    pottery = await _tracker(db, household, "Pottery stall", "both")
    await _make(db, household, user, "Supplies")
    await _make(db, household, user, "Supplies", tracker_id=pottery.id)
    with pytest.raises(Conflict):
        await _make(db, household, user, "supplies", tracker_id=pottery.id)


async def test_tracker_category_kind_fits(
    household: Household, user: User, db: AsyncSession
) -> None:
    money_out = await _tracker(db, household, "Cabin build", "out")
    money_in = await _tracker(db, household, "Pottery stall", "in")
    both = await _tracker(db, household, "Market day", "both")

    with pytest.raises(Conflict, match="money-out tracker takes expense categories only"):
        await _make(db, household, user, "Sales", "income", money_out.id)
    with pytest.raises(Conflict, match="money-in tracker takes income categories only"):
        await _make(db, household, user, "Clay", "expense", money_in.id)
    with pytest.raises(Conflict, match="can't be utilities"):
        await service.create_category(
            db,
            household.id,
            user.id,
            name="Power",
            emoji="⚡",
            kind="expense",
            is_utility=True,
            tracker_id=both.id,
        )
    await _make(db, household, user, "Sales", "income", both.id)
    expense = await _make(db, household, user, "Stand fee", "expense", both.id)
    await _make(db, household, user, "Sales", "income", money_in.id)

    # An update re-checks against the tracker.
    out_cat = await _make(db, household, user, "Timber", "expense", money_out.id)
    with pytest.raises(Conflict):
        await service.update_category(db, user.id, out_cat, kind="income")
    with pytest.raises(Conflict):
        await service.update_category(db, user.id, expense, is_utility=True)
    await service.update_category(db, user.id, expense, kind="income")


async def test_reorder_within_tracker(household: Household, user: User, db: AsyncSession) -> None:
    pottery = await _tracker(db, household, "Pottery stall", "both")
    own = await _make(db, household, user, "Groceries")
    a = await _make(db, household, user, "Clay", tracker_id=pottery.id)
    b = await _make(db, household, user, "Glaze", tracker_id=pottery.id)
    c = await _make(db, household, user, "Kiln", tracker_id=pottery.id)

    with pytest.raises(Conflict):
        await service.reorder(db, user.id, [a, b, c, own], tracker_id=pottery.id)
    with pytest.raises(Conflict):
        await service.reorder(db, user.id, [own, a, b, c])
    await service.reorder(db, user.id, [c, a, b], tracker_id=pottery.id)
    names = [x.id for x in await service.list_categories(db, trackers=pottery.id)]
    assert names == [c, a, b]

    # Restore renumbers within its own scope only.
    await service.archive_category(db, user.id, a)
    await service.restore_category(db, user.id, a)
    assert [x.id for x in await service.list_categories(db, trackers=pottery.id)] == [c, a, b]
    assert [x.id for x in await service.list_categories(db)] == [own]


async def test_api_include_trackers(
    logged_in: httpx.AsyncClient, household: Household, app: object
) -> None:
    factory = app.state.session_factory  # type: ignore[attr-defined]
    async with factory() as s:
        t = Tracker(household_id=household.id, name="Pottery stall", kind="both")
        s.add(t)
        await s.commit()
        tid = t.id
    sess = (await logged_in.get("/api/v1/auth/session")).json()
    h = {"X-CSRF-Token": sess["csrf_token"]}
    await logged_in.post(
        "/api/v1/categories",
        headers=h,
        json={"name": "Groceries", "emoji": "🛒", "kind": "expense"},
    )
    r = await logged_in.post(
        "/api/v1/categories",
        headers=h,
        json={"name": "Clay", "emoji": "🧱", "kind": "expense", "tracker_id": str(tid)},
    )
    assert r.status_code == 201 and r.json()["tracker_id"] == str(tid)

    plain = (await logged_in.get("/api/v1/categories")).json()
    assert [c["name"] for c in plain] == ["Groceries"] and plain[0]["tracker_id"] is None
    every = (await logged_in.get("/api/v1/categories?include_trackers=true")).json()
    assert {c["name"]: c["tracker_id"] for c in every} == {"Groceries": None, "Clay": str(tid)}

    clay = r.json()["id"]
    bad = await logged_in.patch(f"/api/v1/categories/{clay}", headers=h, json={"is_utility": True})
    assert bad.status_code == 409
    ok = await logged_in.put(
        f"/api/v1/categories/order?tracker_id={tid}", headers=h, json={"ids": [clay]}
    )
    assert ok.status_code == 204
