"""What household Expenses lists and counts once trackers exist.

Invented data: "Cabin build" is a money-out tracker paid from the shown everyday account,
"Pottery stall" a both tracker with its own account hidden from Expenses.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, or_, select
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import EMPTY_FACTS, tracker_facts
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import Account, BankTransaction
from finpanel.modules.categories.models import Category
from finpanel.modules.expenses import summary
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.household.models import Household
from finpanel.modules.plan import closing
from finpanel.modules.trackers import descriptors
from finpanel.modules.trackers.models import Tracker
from tests.modules.expenses.conftest import add_tx, bank_account, category
from tests.modules.plan.conftest import ctx

D = Decimal
SEP = date(2026, 9, 1)
SEP_TEXT = "2026-09"


def _cat(c: uuid.UUID, source: str = "manual", **more: Any) -> dict[str, Any]:
    return dict(classification="categorised", category_id=c, triage_source=source, **more)


@dataclass
class World:
    everyday: Account
    pottery: Account
    stall: Tracker
    cabin: Tracker
    groceries: uuid.UUID
    side_income: uuid.UUID
    hobby_costs: uuid.UUID
    timber: uuid.UUID
    sales: uuid.UUID
    supplies: uuid.UUID
    rows: dict[str, BankTransaction]


async def _tracker_category(
    db: AsyncSession, household: Household, tracker: Tracker, name: str, kind: str
) -> uuid.UUID:
    c = Category(household_id=household.id, name=name, emoji="x", kind=kind, tracker_id=tracker.id)
    db.add(c)
    await db.flush()
    return c.id


async def _world(household: Household, db: AsyncSession) -> World:
    descriptors.register()
    everyday = await bank_account(household, db, name="Everyday", uid="u-everyday")
    pottery = await bank_account(household, db, name="Pottery account", uid="u-pottery")
    groceries = await category(db, household, "Groceries")
    side_income = await category(db, household, "Side income", kind="income")
    hobby_costs = await category(db, household, "Hobby costs")
    cabin = Tracker(household_id=household.id, name="Cabin build", kind="out")
    stall = Tracker(household_id=household.id, name="Pottery stall", kind="both", sort_order=1)
    db.add_all([cabin, stall])
    await db.flush()
    timber = await _tracker_category(db, household, cabin, "Timber", "expense")
    sales = await _tracker_category(db, household, stall, "Sales", "income")
    supplies = await _tracker_category(db, household, stall, "Supplies", "expense")
    # What assigning an account to a tracker does (Task 8's route does it the same way).
    pottery.tracker_id = stall.id
    pottery.in_expenses = False
    await db.flush()
    rows = {
        "groceries": await add_tx(db, everyday, "-40.00", date(2026, 9, 2), **_cat(groceries)),
        "unsorted": await add_tx(db, everyday, "-12.00", date(2026, 9, 3)),
        "timber": await add_tx(db, everyday, "-300.00", date(2026, 9, 4), **_cat(timber)),
        "everyday_sale": await add_tx(db, everyday, "50.00", date(2026, 9, 5), **_cat(sales)),
        "sale": await add_tx(db, pottery, "120.00", date(2026, 9, 6), **_cat(sales)),
        "pottery_in": await add_tx(db, pottery, "35.00", date(2026, 9, 7)),
        "pottery_out": await add_tx(db, pottery, "-20.00", date(2026, 9, 8)),
        "supplies": await add_tx(db, pottery, "-15.00", date(2026, 9, 9), **_cat(supplies)),
        "pending": await add_tx(db, pottery, "-5.00", date(2026, 9, 10), status="pending"),
        "transfer": await add_tx(
            db,
            pottery,
            "-100.00",
            date(2026, 9, 11),
            classification="transfer",
            triage_source="manual",
        ),
        "october": await add_tx(db, pottery, "7.00", date(2026, 10, 2)),
    }
    return World(
        everyday,
        pottery,
        stall,
        cabin,
        groceries,
        side_income,
        hobby_costs,
        timber,
        sales,
        supplies,
        rows,
    )


async def _listed(db: AsyncSession, household: Household, **f: Any) -> set[uuid.UUID]:
    page = await tx.list_transactions(db, tx.TxFilter(household.id, **f), limit=500)
    assert page.total == len(page.rows)
    return {r.id for r in page.rows}


def _ids(w: World, *names: str) -> set[uuid.UUID]:
    return {w.rows[n].id for n in names}


def _sql(clauses: list[Any]) -> str:
    stmt = select(tx.T.id).where(*clauses)
    return str(stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))


async def _figures(db: AsyncSession, household: Household) -> dict[str, Any]:
    hid = household.id
    month = (await summary.month_summary(db, hid, SEP_TEXT)).model_dump()
    return {
        "summary": month,
        "year": (await summary.year_view(db, hid, 2026)).model_dump(),
        "counts_month": await tx.count_views(db, hid, SEP),
        "counts_all": await tx.count_views(db, hid, None),
        "latest": await tx.latest_unsorted_date(db, hid),
        "list": [r.id for r in (await tx.list_transactions(db, tx.TxFilter(hid))).rows],
        "triage": (await tx.list_transactions(db, tx.TxFilter(hid, view="triage"))).total,
        "money_out": [r.id for r in await tx.month_money_out(db, hid, SEP)],
        "rules": await tx.rule_usage(db, hid, 2026),
        "first": await tx.first_reporting_month(
            db, hid, [c["category_id"] for c in month["categories"]]
        ),
    }


async def test_no_trackers_queries_unchanged(household: Household, db: AsyncSession) -> None:
    descriptors.register()
    hid = household.id
    everyday = await bank_account(household, db, name="Everyday", uid="u-everyday")
    savings = await bank_account(household, db, name="Savings", uid="u-savings")
    savings.in_expenses = False
    groceries = await category(db, household, "Groceries")
    wages = await category(db, household, "Wages", kind="income")
    rule = CategorisationRule(household_id=hid, pattern="grocer", action="categorise")
    db.add(rule)
    await db.flush()
    await add_tx(
        db, everyday, "-40.00", date(2026, 9, 2), **_cat(groceries, "rule", rule_id=rule.id)
    )
    await add_tx(db, everyday, "900.00", date(2026, 9, 25), **_cat(wages))
    await add_tx(db, everyday, "-12.00", date(2026, 9, 3))
    await add_tx(db, everyday, "-9.00", date(2026, 9, 4), currency="USD", **_cat(groceries))
    await add_tx(db, everyday, "-3.00", date(2026, 9, 5), status="pending")
    await add_tx(db, savings, "-70.00", date(2026, 9, 6), **_cat(groceries))
    await add_tx(db, savings, "-8.00", date(2026, 9, 7))

    # No trackers: every Expenses condition is today's, clause for clause.
    facts = await tracker_facts.get(db, hid)
    assert facts.empty
    assert _sql([tx.in_expenses(hid, EMPTY_FACTS)]) == _sql([tx.shown_in_expenses(hid)])
    f = tx.TxFilter(hid, view="triage", category_id=groceries, month=SEP)
    assert _sql(tx._conditions(f, EMPTY_FACTS)) == _sql(
        [
            tx.T.household_id == hid,
            tx.shown_in_expenses(hid),
            or_(
                tx.REPORTING_MONTH == SEP,
                and_(tx.T.effective_date >= SEP, tx.T.effective_date <= date(2026, 9, 30)),
            ),
            tx._UNSORTED,
            tx.T.category_id == groceries,
        ]
    )
    before = await _figures(db, household)
    assert before["summary"]["spent"] == D("40.00")
    assert before["summary"]["other_currency"] == 1

    # Trackers that hold nothing yet (one archived, one with an empty own account) change
    # no figure, no list and no count.
    cabin = Tracker(household_id=hid, name="Cabin build", kind="out")
    stall = Tracker(household_id=hid, name="Pottery stall", kind="both", sort_order=1)
    db.add_all([cabin, stall])
    await db.flush()
    await _tracker_category(db, household, cabin, "Timber", "expense")
    sales = await _tracker_category(db, household, stall, "Sales", "income")
    stall.income_counted_in = wages
    pottery = await bank_account(household, db, name="Pottery account", uid="u-pottery")
    pottery.tracker_id = stall.id
    pottery.in_expenses = False
    cabin.archived_at = datetime(2026, 9, 1, tzinfo=UTC)
    await db.flush()
    assert not (await tracker_facts.get(db, hid)).empty
    assert sales  # a counted side with no entries yet
    assert await _figures(db, household) == before


async def test_uncounted_tracker_entry_listed_not_totalled(
    household: Household, db: AsyncSession
) -> None:
    w = await _world(household, db)
    listed = await _listed(db, household, month=SEP)
    assert listed == _ids(w, "groceries", "unsorted", "timber", "everyday_sale")
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    assert (s.spent, s.income) == (D("40.00"), D("0"))
    assert {c.category_id: c.total for c in s.categories} == {w.groceries: D("-40.00")}
    # Listed entries in no total are decided, like a transfer.
    assert (s.booked, s.sorted, s.unsorted) == (4, 3, 1)
    assert await _listed(db, household, month=SEP, category_id=w.timber) == _ids(w, "timber")


async def test_counted_side_rolls_into_household_category(
    household: Household, db: AsyncSession
) -> None:
    w = await _world(household, db)
    w.stall.income_counted_in = w.side_income
    await db.flush()
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    # 50 (on the everyday account) + 120 (categorised, own account) + 35 (uncategorised).
    assert {c.category_id: c.total for c in s.categories} == {
        w.groceries: D("-40.00"),
        w.side_income: D("205.00"),
    }
    assert (s.spent, s.income, s.net) == (D("40.00"), D("205.00"), D("165.00"))
    tracker_ids = {w.timber, w.sales, w.supplies}
    assert not tracker_ids & {c.category_id for c in s.categories}
    year = await summary.year_view(db, household.id, 2026)
    assert not tracker_ids & {c.category_id for m in year.months for c in m.categories}
    assert year.months[8].income == D("205.00")
    assert (s.booked, s.sorted, s.unsorted, s.other_currency) == (6, 5, 1, 0)
    listed = await _listed(db, household, month=SEP)
    assert listed == _ids(
        w, "groceries", "unsorted", "timber", "everyday_sale", "sale", "pottery_in"
    )
    # Money out of the own account doesn't count while its side is off.
    assert not _ids(w, "pottery_out", "supplies", "pending", "transfer") & listed

    # Another currency on the own account: listed, counted and named, never in a total.
    usd = await add_tx(db, w.pottery, "9.00", date(2026, 9, 12), currency="USD")
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    assert s.income == D("205.00") and s.other_currency == 1
    assert (s.booked, s.sorted, s.unsorted) == (7, 6, 1)
    assert usd.id in await _listed(db, household, month=SEP, category_id=w.side_income)


async def test_counted_category_list_equals_total(household: Household, db: AsyncSession) -> None:
    w = await _world(household, db)
    w.stall.income_counted_in = w.side_income
    w.stall.spending_counted_in = w.hobby_costs
    await db.flush()
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    totals = {c.category_id: c.total for c in s.categories}
    for cat, names in (
        (w.side_income, ("everyday_sale", "sale", "pottery_in")),
        (w.hobby_costs, ("pottery_out", "supplies")),
        (w.groceries, ("groceries",)),
    ):
        page = await tx.list_transactions(
            db,
            tx.TxFilter(household.id, month=SEP, include_booked_elsewhere=False, category_id=cat),
        )
        assert {r.id for r in page.rows} == _ids(w, *names)
        assert sum((r.amount for r in page.rows), D("0")) == totals[cat]
    assert (s.spent, s.income) == (D("75.00"), D("205.00"))
    assert (s.booked, s.sorted, s.unsorted) == (8, 7, 1)
    assert await tx.first_reporting_month(db, household.id, [w.hobby_costs]) == SEP

    # A rule's "Matched this year" equals the list its link opens, on any account.
    rule = CategorisationRule(household_id=household.id, pattern="clay", action="categorise")
    db.add(rule)
    await db.flush()
    w.rows["supplies"].rule_id = rule.id
    w.rows["supplies"].triage_source = "rule"
    await db.flush()
    assert (await tx.rule_usage(db, household.id, 2026))[rule.id][0] == 1
    assert await tx.rule_year_listed(db, household.id, rule.id, 2026) == 1
    w.stall.spending_counted_in = None
    await db.flush()
    assert rule.id not in await tx.rule_usage(db, household.id, 2026)
    assert await tx.rule_year_listed(db, household.id, rule.id, 2026) == 0


async def test_triage_view_excludes_tracker_own_accounts(
    household: Household, db: AsyncSession
) -> None:
    w = await _world(household, db)
    w.stall.income_counted_in = w.side_income
    w.stall.spending_counted_in = w.hobby_costs
    await db.flush()
    assert await _listed(db, household, view="triage") == _ids(w, "unsorted")
    assert await _listed(db, household, view="triage", month=SEP) == _ids(w, "unsorted")
    assert (await tx.count_views(db, household.id, SEP))["triage"] == 1
    assert (await tx.count_views(db, household.id, None))["triage"] == 1
    # The own account's October entry is listed under Side income, but nothing waits there.
    assert await tx.latest_unsorted_date(db, household.id) == SEP
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    assert (s.unsorted, s.unsorted_out_total) == (1, D("12.00"))

    # Even an own account still shown in Expenses never offers its entries to categorise.
    w.pottery.in_expenses = True
    await db.flush()
    assert await _listed(db, household, view="triage") == _ids(w, "unsorted")
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    assert s.unsorted == 1 and s.booked == s.sorted + s.unsorted


async def test_switching_off_drops_from_totals(household: Household, db: AsyncSession) -> None:
    w = await _world(household, db)
    w.stall.income_counted_in = w.side_income
    await db.flush()
    assert (await summary.month_summary(db, household.id, SEP_TEXT)).income == D("205.00")
    w.stall.income_counted_in = None
    await db.flush()
    s = await summary.month_summary(db, household.id, SEP_TEXT)
    assert s.income == D("0")
    assert {c.category_id for c in s.categories} == {w.groceries}
    # The sale paid into the everyday account stays listed, in no total.
    listed = await _listed(db, household, month=SEP)
    assert w.rows["everyday_sale"].id in listed
    assert not _ids(w, "sale", "pottery_in") & listed
    assert await _listed(db, household, month=SEP, category_id=w.side_income) == set()


async def test_closed_month_shows_changed_after_switch(
    household: Household, db: AsyncSession
) -> None:
    w = await _world(household, db)
    oct_3 = ctx(date(2026, 10, 3))
    await closing.close_month(db, household.id, household.id, SEP, oct_3, again=False)
    row = await closing.close_row(db, household.id, SEP)
    assert row is not None and row.income == D("0")
    assert await closing.changes(db, household.id, SEP, row) == []
    w.stall.income_counted_in = w.side_income
    await db.flush()
    (change,) = await closing.changes(db, household.id, SEP, row)
    assert (change.category_id, change.before, change.after, change.delta) == (
        w.side_income,
        D("0"),
        D("205.00"),
        D("205.00"),
    )
    assert row.income == D("0")  # the snapshot itself stays as it was


async def test_dateless_entries_never_in_expenses(household: Household, db: AsyncSession) -> None:
    w = await _world(household, db)
    hid = household.id
    w.stall.income_counted_in = w.side_income
    w.stall.spending_counted_in = w.hobby_costs
    rule = CategorisationRule(household_id=hid, pattern="kiln", action="categorise")
    db.add(rule)
    await db.flush()
    year_totals = (date(2026, 1, 1), date(2026, 12, 31), "EUR")
    before = await _figures(db, household)
    totals_before = await tx.category_totals(db, hid, *year_totals)
    assert before["first"] == SEP

    # Rows whose day nobody knows: one in a counted tracker category on the shown account,
    # one uncategorised on the tracker's own account, on its counted side.
    in_category = await add_tx(
        db,
        w.everyday,
        "-25.00",
        date(2026, 8, 20),
        source="manual",
        date_known=False,
        **_cat(w.supplies, "rule", rule_id=rule.id),
    )
    on_own = await add_tx(
        db, w.pottery, "-18.00", date(2026, 9, 15), source="manual", date_known=False
    )
    dateless = {in_category.id, on_own.id}

    assert not dateless & await _listed(db, household)
    assert not dateless & await _listed(db, household, month=date(2026, 8, 1))
    assert not dateless & await _listed(db, household, month=SEP)
    assert not dateless & await _listed(db, household, category_id=w.hobby_costs)
    assert not dateless & await _listed(
        db, household, category_id=w.hobby_costs, include_booked_elsewhere=False
    )
    after = await _figures(db, household)
    # The year view's transaction_count counts every stored row by its day (what an import
    # would replace): not the Expenses scope this test is about.
    for figures in (before, after):
        for m in figures["year"]["months"]:
            m.pop("transaction_count")
    assert after == before
    assert await tx.category_totals(db, hid, *year_totals) == totals_before
