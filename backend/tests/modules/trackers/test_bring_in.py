"""Bringing a household category into a tracker."""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import httpx
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.categories.models import Category
from finpanel.modules.expenses import summary
from finpanel.modules.expenses.models import CategorisationRule, CategorisationRuleOption
from finpanel.modules.household.models import Household
from finpanel.modules.plan import closing
from finpanel.modules.trackers import descriptors
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import add_tx, bank_account, category
from tests.modules.plan.conftest import ctx
from tests.modules.trackers.conftest import cat, committed, make_page

API = "/api/v1"
D = Decimal


async def _csrf(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get(f"{API}/auth/session")).json()["csrf_token"]}


async def _world(app: FastAPI, household: Household) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    """The "Pottery stall" page, a household "Side income" category with two entries and
    a rule offering it first and a household category second."""
    p = await make_page(app, household, "both")
    async with committed(app) as s:
        side = await category(s, household, "Side income", kind="income")
        other = await category(s, household, "Hobby")
        a = await bank_account(household, s, name="Spare", uid="u-spare")
        await add_tx(s, a, "50.00", date(2026, 9, 5), **cat(side))
        await add_tx(
            s,
            a,
            "20.00",
            date(2026, 9, 6),
            **cat(side),
            counts_in_month=date(2026, 10, 1),
            counts_in_source="manual",
        )
        rule = CategorisationRule(household_id=household.id, pattern="clay", action="categorise")
        s.add(rule)
        await s.flush()
        s.add_all(
            [
                CategorisationRuleOption(rule_id=rule.id, category_id=side, position=0),
                CategorisationRuleOption(rule_id=rule.id, category_id=other, position=1),
            ]
        )
    return p.tracker, side, other


async def test_preview_counts(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    tracker, side, _ = await _world(app, household)
    r = await logged_in.get(f"{API}/trackers/{tracker}/bring-in/{side}")
    assert r.status_code == 200 and r.json() == {"entries": 2, "rules": 1}


async def test_bring_in_moves_entries_and_rules(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    tracker, side, other = await _world(app, household)
    r = await logged_in.post(
        f"{API}/trackers/{tracker}/bring-in",
        headers=await _csrf(logged_in),
        json={"category_id": str(side)},
    )
    assert r.status_code == 201, r.text
    new = uuid.UUID(r.json()["id"])
    assert (r.json()["name"], r.json()["kind"], r.json()["tracker_id"]) == (
        "Side income",
        "income",
        str(tracker),
    )
    async with committed(app) as s:
        rows = (
            (await s.execute(select(BankTransaction).where(BankTransaction.category_id == new)))
            .scalars()
            .all()
        )
        assert len(rows) == 2
        assert {(t.triage_source, t.counts_in_month) for t in rows} == {
            ("manual", None),
            ("manual", date(2026, 10, 1)),
        }
        old = (
            (await s.execute(select(BankTransaction).where(BankTransaction.category_id == side)))
            .scalars()
            .all()
        )
        assert old == []
        opts = (
            (
                await s.execute(
                    select(CategorisationRuleOption).order_by(CategorisationRuleOption.position)
                )
            )
            .scalars()
            .all()
        )
        assert [(o.category_id, o.position) for o in opts] == [(new, 0), (other, 1)]
        t = await s.get(Tracker, tracker)
        assert t is not None and t.income_counted_in == side
        assert (await s.get(Category, side)) is not None
        log = (
            (
                await s.execute(
                    select(AuditLog).where(AuditLog.action == "tracker.category_brought_in")
                )
            )
            .scalars()
            .all()
        )
        assert len(log) == 1


async def test_bring_in_rule_already_offering_target_keeps_one(
    app: FastAPI, household: Household, db: AsyncSession
) -> None:
    from finpanel.modules.expenses import rules as expense_rules

    a = await category(db, household, "A")
    b = await category(db, household, "B")
    c = await category(db, household, "C")
    rule = CategorisationRule(household_id=household.id, pattern="x", action="categorise")
    db.add(rule)
    await db.flush()
    db.add_all(
        CategorisationRuleOption(rule_id=rule.id, category_id=cid, position=i)
        for i, cid in enumerate([a, b, c])
    )
    await db.flush()
    assert await expense_rules.move_category_options(db, a, c) == 1
    opts = (
        (
            await db.execute(
                select(CategorisationRuleOption.category_id).order_by(
                    CategorisationRuleOption.position
                )
            )
        )
        .scalars()
        .all()
    )
    assert opts == [c, b]


async def test_bring_in_keeps_expenses_figures(household: Household, db: AsyncSession) -> None:
    from finpanel.modules.trackers import service

    descriptors.register()
    everyday = await bank_account(household, db, name="Everyday", uid="u-everyday")
    side = await category(db, household, "Side income", kind="income")
    await add_tx(db, everyday, "80.00", date(2026, 9, 5), **cat(side))
    t = Tracker(household_id=household.id, name="Pottery stall", kind="both")
    db.add(t)
    await db.flush()
    sep = date(2026, 9, 1)
    await closing.close_month(
        db, household.id, household.id, sep, ctx(date(2026, 10, 3)), again=False
    )
    row = await closing.close_row(db, household.id, sep)
    assert row is not None
    before = (await summary.month_summary(db, household.id, "2026-09")).model_dump()
    new = await service.bring_in(db, household.id, household.id, t.id, side)
    after = (await summary.month_summary(db, household.id, "2026-09")).model_dump()
    assert after == before
    assert after["income"] == D("80.00")
    assert await closing.changes(db, household.id, sep, row) == []
    assert new.tracker_id == t.id


async def test_bring_in_untick_drops_from_totals(household: Household, db: AsyncSession) -> None:
    from finpanel.modules.trackers import service

    descriptors.register()
    everyday = await bank_account(household, db, name="Everyday", uid="u-everyday")
    side = await category(db, household, "Side income", kind="income")
    await add_tx(db, everyday, "80.00", date(2026, 9, 5), **cat(side))
    t = Tracker(household_id=household.id, name="Pottery stall", kind="both")
    db.add(t)
    await db.flush()
    await service.bring_in(db, household.id, household.id, t.id, side, keep_counting=False)
    assert t.income_counted_in is None
    s = await summary.month_summary(db, household.id, "2026-09")
    assert s.income == D("0")
    assert side not in {c.category_id for c in s.categories}


async def test_bring_in_refusals(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient
) -> None:
    tracker, side, _ = await _world(app, household)
    async with committed(app) as s:
        util = Category(
            household_id=household.id, name="Water", emoji="x", kind="expense", is_utility=True
        )
        old = Category(household_id=household.id, name="Old", emoji="x", kind="expense")
        old.archived_at = __import__("datetime").datetime.now(__import__("datetime").UTC)
        dup = Category(household_id=household.id, name="supplies", emoji="x", kind="expense")
        counted = Category(household_id=household.id, name="Counted", emoji="x", kind="expense")
        s.add_all([util, old, dup, counted])
        await s.flush()
        other_t = Tracker(
            household_id=household.id,
            name="Cabin build",
            kind="out",
            spending_counted_in=counted.id,
        )
        s.add(other_t)
        await s.flush()
        only_out = Tracker(household_id=household.id, name="Shed", kind="out")
        s.add(only_out)
        await s.flush()
        theirs = Category(
            household_id=household.id,
            name="Timber",
            emoji="x",
            kind="expense",
            tracker_id=other_t.id,
        )
        s.add(theirs)
        await s.flush()
        ids = [util.id, old.id, dup.id, counted.id, theirs.id]
        shed = only_out.id
    h = await _csrf(logged_in)
    for cid in ids:
        r = await logged_in.post(
            f"{API}/trackers/{tracker}/bring-in", headers=h, json={"category_id": str(cid)}
        )
        assert r.status_code == 409, (cid, r.text)
        r = await logged_in.get(f"{API}/trackers/{tracker}/bring-in/{cid}")
        assert r.status_code == 409
    # A kind the tracker lacks: income into a money-out tracker.
    r = await logged_in.post(
        f"{API}/trackers/{shed}/bring-in", headers=h, json={"category_id": str(side)}
    )
    assert r.status_code == 409
