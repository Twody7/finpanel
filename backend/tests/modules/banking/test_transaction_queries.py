from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category


async def test_lists_newest_first_with_account_names(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, name="CGD")
    old = await add_tx(db, a, "-1.00", date(2026, 9, 1))
    new = await add_tx(db, a, "-2.00", date(2026, 9, 2))
    page = await tx.list_transactions(db, tx.TxFilter(household.id))
    assert [r.id for r in page.rows] == [new.id, old.id]
    assert page.rows[0].account_name == "CGD"
    assert (page.total, page.start_index, page.has_prev, page.has_next) == (2, 0, False, False)


async def test_month_and_view_filters(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    unsorted = await add_tx(db, a, "-1.00", date(2026, 9, 3))
    await add_tx(db, a, "-1.00", date(2026, 9, 4), status="pending")
    by_rule = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 5),
        classification="categorised",
        category_id=food,
        triage_source="rule",
    )
    await add_tx(db, a, "-1.00", date(2026, 8, 31))
    sept = dict(date_from=date(2026, 9, 1), date_to=date(2026, 9, 30))
    triage = await tx.list_transactions(db, tx.TxFilter(household.id, view="triage", **sept))
    rule = await tx.list_transactions(db, tx.TxFilter(household.id, view="rule", **sept))
    everything = await tx.list_transactions(db, tx.TxFilter(household.id, **sept))
    assert [r.id for r in triage.rows] == [unsorted.id]
    assert [r.id for r in rule.rows] == [by_rule.id]
    assert everything.total == 3
    assert await tx.count_views(db, household.id, date(2026, 9, 1)) == {
        "triage": 1,
        "rule": 1,
        "all": 3,
    }


async def test_search_is_case_insensitive_over_counterparty_and_remittance(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    hit = await add_tx(
        db, a, "-1.00", date(2026, 9, 1), counterparty=None, remittance="EDP COMERCIAL"
    )
    await add_tx(db, a, "-1.00", date(2026, 9, 1), counterparty="Corner Grocer")
    page = await tx.list_transactions(db, tx.TxFilter(household.id, q="edp"))
    assert [r.id for r in page.rows] == [hit.id]
    # LIKE wildcards in the query are literal characters, not patterns.
    assert (await tx.list_transactions(db, tx.TxFilter(household.id, q="%"))).rows == []


async def test_keyset_pages_do_not_move_when_rows_get_sorted(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    rows = [await add_tx(db, a, "-1.00", date(2026, 9, 1) + timedelta(days=i)) for i in range(5)]
    f = tx.TxFilter(household.id, view="triage")
    first = await tx.list_transactions(db, f, limit=2)
    assert [r.id for r in first.rows] == [rows[4].id, rows[3].id]
    assert first.has_next and not first.has_prev
    # Sort everything on page 1; page 2 must still start right after page 1's last row.
    for r in first.rows:
        row = await db.get(type(rows[0]), r.id)
        assert row is not None
        row.classification, row.category_id, row.triage_source = "categorised", food, "manual"
    await db.flush()
    second = await tx.list_transactions(db, f, older_than=first.rows[-1].position, limit=2)
    assert [r.id for r in second.rows] == [rows[2].id, rows[1].id]
    back = await tx.list_transactions(
        db,
        tx.TxFilter(household.id),
        newer_than=tx.Position(rows[2].effective_date, rows[2].id),
        limit=2,
    )
    assert [r.id for r in back.rows] == [rows[4].id, rows[3].id]
    assert back.start_index == 0


async def test_start_index_counts_rows_before_the_page(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rows = [await add_tx(db, a, "-1.00", date(2026, 9, 1) + timedelta(days=i)) for i in range(3)]
    page = await tx.list_transactions(
        db,
        tx.TxFilter(household.id),
        older_than=tx.Position(rows[2].effective_date, rows[2].id),
        limit=1,
    )
    assert (page.start_index, page.total, page.has_prev, page.has_next) == (1, 3, True, True)


async def test_latest_unsorted_date_ignores_pending_and_sorted(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    assert await tx.latest_unsorted_date(db, household.id) is None
    await add_tx(db, a, "-1.00", date(2026, 8, 1))
    await add_tx(db, a, "-1.00", date(2026, 10, 3), status="pending")
    await add_tx(
        db, a, "-1.00", date(2026, 9, 9), classification="excluded", triage_source="manual"
    )
    assert await tx.latest_unsorted_date(db, household.id) == date(2026, 8, 1)


async def test_latest_unsorted_date_follows_the_counts_in_month(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    await add_tx(db, a, "-1.00", date(2026, 6, 20))
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 12),
        counts_in_month=date(2026, 5, 1),
        counts_in_source="manual",
    )
    assert await tx.latest_unsorted_date(db, household.id) == date(2026, 6, 1)
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 14),
        counts_in_month=date(2026, 9, 1),
        counts_in_source="manual",
    )
    assert await tx.latest_unsorted_date(db, household.id) == date(2026, 9, 1)


async def test_rule_candidates_are_unsorted_or_owned_by_the_rule(
    household: Household, db: AsyncSession
) -> None:
    from finpanel.modules.expenses.models import CategorisationRule

    a = await bank_account(household, db)
    rule = CategorisationRule(household_id=household.id, pattern="x", action="exclude")
    db.add(rule)
    await db.flush()
    unsorted = await add_tx(db, a, "-1.00", date(2026, 9, 1))
    owned = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 2),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
    )
    await add_tx(
        db, a, "-1.00", date(2026, 9, 3), classification="excluded", triage_source="manual"
    )
    await add_tx(db, a, "-1.00", date(2026, 9, 4), status="pending")
    assert {r.id for r in await tx.rule_candidates(db, household.id)} == {unsorted.id}
    with_rule = await tx.rule_candidates(db, household.id, include_rule_id=rule.id)
    assert {r.id for r in with_rule} == {unsorted.id, owned.id}
    only = await tx.rule_candidates(db, household.id, ids=[owned.id], include_rule_id=rule.id)
    assert [r.id for r in only] == [owned.id]


async def test_rule_candidates_take_only_rows_a_rule_sorted_alone_at_that_amount(
    household: Household, db: AsyncSession
) -> None:
    from finpanel.modules.expenses.models import CategorisationRule

    a = await bank_account(household, db)
    rule = CategorisationRule(household_id=household.id, pattern="x", action="exclude")
    db.add(rule)
    await db.flush()
    by_rule = {"classification": "excluded", "triage_source": "rule", "rule_id": rule.id}
    alone = await add_tx(db, a, "-9.99", date(2026, 9, 1), **by_rule)
    await add_tx(db, a, "-9.99", date(2026, 9, 2), suggested_rule_id=rule.id, **by_rule)
    await add_tx(db, a, "-4.99", date(2026, 9, 3), **by_rule)
    await add_tx(db, a, "-9.99", date(2026, 9, 4), currency="USD", **by_rule)
    await add_tx(
        db, a, "-9.99", date(2026, 9, 5), classification="excluded", triage_source="manual"
    )
    taken = await tx.rule_candidates(db, household.id, take_amount=(Decimal("-9.99"), "EUR"))
    assert [r.id for r in taken] == [alone.id]


async def test_transfer_candidates_match_opposite_amounts_on_other_accounts(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, name="CGD", uid="u1")
    rev = await bank_account(household, db, name="Revolut", uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    near = await add_tx(db, rev, "500.00", date(2026, 9, 27))
    await add_tx(db, rev, "500.00", date(2026, 9, 30))  # 4 days: outside the window
    await add_tx(db, cgd, "500.00", date(2026, 9, 26))  # same account
    await add_tx(db, rev, "499.99", date(2026, 9, 26))  # different amount
    await add_tx(db, rev, "500.00", date(2026, 9, 26), currency="USD")
    await add_tx(
        db, rev, "500.00", date(2026, 9, 25), classification="excluded", triage_source="manual"
    )
    row = (await tx.rows_by_ids(db, household.id, [out.id]))[0]
    found = await tx.transfer_candidates(db, household.id, row, days=3)
    assert [r.id for r in found] == [near.id]


async def test_transfer_candidates_closest_date_first_ties_by_id(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, name="CGD", uid="u1")
    rev = await bank_account(household, db, name="Revolut", uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    far = await add_tx(db, rev, "500.00", date(2026, 9, 29))
    tie_a = await add_tx(db, rev, "500.00", date(2026, 9, 25))
    tie_b = await add_tx(db, rev, "500.00", date(2026, 9, 27))
    exact = await add_tx(db, rev, "500.00", date(2026, 9, 26))
    row = (await tx.rows_by_ids(db, household.id, [out.id]))[0]
    found = await tx.transfer_candidates(db, household.id, row, days=3)
    first_tie, second_tie = sorted([tie_a.id, tie_b.id])
    assert [r.id for r in found] == [exact.id, first_tie, second_tie, far.id]


async def test_transfer_candidates_include_unpaired_transfers_only(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, name="CGD", uid="u1")
    rev = await bank_account(household, db, name="Revolut", uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    unpaired = await add_tx(
        db, rev, "500.00", date(2026, 9, 26), classification="transfer", triage_source="manual"
    )
    paired = await add_tx(
        db, rev, "500.00", date(2026, 9, 26), classification="transfer", triage_source="manual"
    )
    partner = await add_tx(
        db, cgd, "-500.00", date(2026, 9, 26), classification="transfer", triage_source="manual"
    )
    paired.transfer_peer_id = partner.id
    await db.flush()
    row = (await tx.rows_by_ids(db, household.id, [out.id]))[0]
    found = await tx.transfer_candidates(db, household.id, row, days=3)
    assert [r.id for r in found] == [unpaired.id]


async def test_oldest_first_pages_forward_and_back(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    rows = [await add_tx(db, a, "-1.00", date(2026, 9, 1) + timedelta(days=i)) for i in range(5)]
    f = tx.TxFilter(household.id)
    first = await tx.list_transactions(db, f, oldest_first=True, limit=2)
    assert [r.id for r in first.rows] == [rows[0].id, rows[1].id]
    assert (first.start_index, first.has_prev, first.has_next) == (0, False, True)
    second = await tx.list_transactions(
        db, f, oldest_first=True, newer_than=first.rows[-1].position, limit=2
    )
    assert [r.id for r in second.rows] == [rows[2].id, rows[3].id]
    assert (second.start_index, second.has_prev, second.has_next) == (2, True, True)
    back = await tx.list_transactions(
        db, f, oldest_first=True, older_than=second.rows[0].position, limit=2
    )
    assert [r.id for r in back.rows] == [rows[0].id, rows[1].id]
    assert back.start_index == 0


async def test_a_month_lists_rows_counting_in_it_and_rows_booked_in_it(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    moved_in = await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        counts_in_month=date(2026, 5, 1),
        counts_in_source="manual",
    )
    own = await add_tx(db, a, "-5.00", date(2026, 5, 3))
    moved_out = await add_tx(
        db,
        a,
        "40.00",
        date(2026, 5, 20),
        counts_in_month=date(2026, 4, 1),
        counts_in_source="manual",
    )
    page = await tx.list_transactions(db, tx.TxFilter(household.id, month=date(2026, 5, 1)))
    assert [r.id for r in page.rows] == [moved_in.id, moved_out.id, own.id]
    assert page.rows[0].reporting_month == date(2026, 5, 1)
    assert page.rows[1].reporting_month == date(2026, 4, 1)
    counts = await tx.count_views(db, household.id, date(2026, 5, 1))
    assert counts == {"triage": 2, "rule": 0, "all": 2}  # moved_out counts in April


async def test_keyset_pages_do_not_repeat_or_skip_moved_rows(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    ids = []
    for day in range(1, 11):
        ids.append((await add_tx(db, a, "-1.00", date(2026, 5, day))).id)
        ids.append(
            (
                await add_tx(
                    db,
                    a,
                    "-1.00",
                    date(2026, 7, day),
                    counts_in_month=date(2026, 5, 1),
                    counts_in_source="manual",
                )
            ).id
        )
    f = tx.TxFilter(household.id, month=date(2026, 5, 1))
    seen: list[uuid.UUID] = []
    page = await tx.list_transactions(db, f, limit=3)
    while True:
        seen += [r.id for r in page.rows]
        if not page.has_next:
            break
        page = await tx.list_transactions(db, f, older_than=page.rows[-1].position, limit=3)
    assert sorted(seen) == sorted(ids) and len(seen) == len(set(seen))


async def test_an_account_left_out_of_expenses_leaves_its_lists_and_counts(
    household: Household, db: AsyncSession
) -> None:
    shown = await bank_account(household, db, name="Everyday")
    hidden = await bank_account(household, db, name="Savings", uid="u2")
    hidden.in_expenses = False
    mine = await add_tx(db, shown, "-1.00", date(2026, 9, 3))
    theirs = await add_tx(db, hidden, "-2.00", date(2026, 10, 4))
    page = await tx.list_transactions(db, tx.TxFilter(household.id))
    assert [r.id for r in page.rows] == [mine.id] and page.total == 1
    assert await tx.count_views(db, household.id, None) == {"triage": 1, "rule": 0, "all": 1}
    # October holds only the hidden account's entry: September is the latest to categorise.
    assert await tx.latest_unsorted_date(db, household.id) == date(2026, 9, 1)
    # Everything outside Expenses still sees it.
    both = {mine.id, theirs.id}
    assert {r.id for r in await tx.rows_by_ids(db, household.id, [mine.id, theirs.id])} == both
    assert {
        r.id for r in await tx.booked_rows(db, household.id, date(2026, 9, 1), date(2026, 10, 31))
    } == both
    assert await tx.transaction_counts_by_month(db, household.id, 2026) == {9: 1, 10: 1}
