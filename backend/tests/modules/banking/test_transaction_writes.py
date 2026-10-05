from __future__ import annotations

import uuid
from datetime import date

import pytest
from sqlalchemy import event, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import BankTransaction
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account, category


async def _rule(db: AsyncSession, household: Household, pattern: str = "x") -> uuid.UUID:
    r = CategorisationRule(household_id=household.id, pattern=pattern, action="exclude")
    db.add(r)
    await db.flush()
    return r.id


async def add_rule(db: AsyncSession, household: Household, pattern: str) -> CategorisationRule:
    rule = CategorisationRule(household_id=household.id, pattern=pattern, action="exclude")
    db.add(rule)
    await db.flush()
    return rule


async def test_set_outcome_returns_the_previous_state(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1))
    snaps = await tx.set_outcome(
        db, household.id, [row.id], classification="categorised", category_id=food
    )
    assert snaps == [tx.Snapshot(row.id, None, None, None, None, None, None)]
    assert (row.classification, row.category_id, row.triage_source) == (
        "categorised",
        food,
        "manual",
    )
    assert row.triaged_at is not None


async def test_pending_rows_cannot_be_sorted(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), status="pending")
    with pytest.raises(tx.PendingTransaction):
        await tx.set_outcome(db, household.id, [row.id], classification="excluded")


async def test_unknown_ids_are_not_found(household: Household, db: AsyncSession) -> None:
    with pytest.raises(NotFound):
        await tx.set_outcome(db, household.id, [uuid.uuid4()], classification="excluded")


async def test_sorting_one_side_of_a_pair_releases_the_other(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    assert (out.transfer_peer_id, into.transfer_peer_id) == (into.id, out.id)
    snaps = await tx.set_outcome(db, household.id, [out.id], classification="excluded")
    assert {s.id for s in snaps} == {out.id, into.id}
    assert into.classification is None and into.transfer_peer_id is None
    assert out.transfer_peer_id is None


async def test_clear_then_restore_round_trips(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    rule = await _rule(db, household)
    row = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 1),
        classification="categorised",
        category_id=food,
        triage_source="rule",
        rule_id=rule,
    )
    snaps = await tx.clear_outcome(db, household.id, [row.id])
    assert row.classification is None and row.rule_id is None
    await tx.restore(db, household.id, snaps, valid_rule_ids={rule})
    assert (row.classification, row.category_id, row.triage_source, row.rule_id) == (
        "categorised",
        food,
        "rule",
        rule,
    )


async def test_restore_downgrades_a_vanished_rule_to_manual(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1))
    gone = uuid.uuid4()
    snap = tx.Snapshot(row.id, "categorised", food, "rule", gone, None, None)
    await tx.restore(db, household.id, [snap], valid_rule_ids=set())
    assert (row.triage_source, row.rule_id) == ("manual", None)


async def test_write_rule_states_sorts_suggests_and_unsorts(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    rule = await _rule(db, household)
    one = await add_tx(db, a, "-1.00", date(2026, 9, 1))
    two = await add_tx(db, a, "-1.00", date(2026, 9, 2))
    three = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 3),
        classification="excluded",
        triage_source="rule",
        rule_id=rule,
    )
    await tx.write_rule_states(
        db,
        household.id,
        [
            tx.RuleState(one.id, "categorised", food, rule, None),
            tx.RuleState(two.id, None, None, None, rule),
            tx.RuleState(three.id, None, None, None, None),
        ],
    )
    assert (one.classification, one.triage_source, one.rule_id) == ("categorised", "rule", rule)
    assert (two.classification, two.suggested_rule_id) == (None, rule)
    assert (three.classification, three.triage_source, three.rule_id) == (None, None, None)


async def test_write_rule_states_never_touches_manual_rows(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    row = await add_tx(
        db, a, "-1.00", date(2026, 9, 1), classification="excluded", triage_source="manual"
    )
    await tx.write_rule_states(db, household.id, [tx.RuleState(row.id, None, None, None, None)])
    assert row.classification == "excluded"


async def test_detach_rule_turns_its_rows_manual(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    rule = await _rule(db, household)
    row = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 9, 1),
        classification="excluded",
        triage_source="rule",
        rule_id=rule,
    )
    await tx.detach_rule(db, household.id, rule)
    await db.refresh(row)
    assert (row.triage_source, row.classification) == ("manual", "excluded")


async def test_snapshots_capture_state_before_any_mutation_in_a_batch(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    snaps = await tx.set_outcome(db, household.id, [out.id, into.id], classification="excluded")
    by_id = {s.id: s for s in snaps}
    assert by_id[into.id].classification == "transfer"
    assert by_id[into.id].transfer_peer_id == out.id
    assert isinstance(await db.get(BankTransaction, out.id), BankTransaction)


async def test_undo_of_one_side_restores_both_sides_paired(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    snaps = await tx.set_outcome(db, household.id, [out.id], classification="excluded")
    await tx.restore(db, household.id, snaps, valid_rule_ids=set())
    assert (out.classification, out.transfer_peer_id) == ("transfer", into.id)
    assert (into.classification, into.transfer_peer_id) == ("transfer", out.id)


async def test_restoring_a_lone_snapshot_never_creates_an_asymmetric_pair(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, out.id, into.id, source="manual")
    snaps = await tx.clear_outcome(db, household.id, [out.id])
    await tx.set_outcome(db, household.id, [into.id], classification="excluded")
    lone = [s for s in snaps if s.id == out.id]
    await tx.restore(db, household.id, lone, valid_rule_ids=set())
    assert (out.classification, out.transfer_peer_id) == ("transfer", None)
    assert (into.classification, into.transfer_peer_id) == ("excluded", None)


async def _behind_the_session(db: AsyncSession, row: BankTransaction, **values: object) -> None:
    """Change a row in the database without the session's identity map noticing.

    Stands in for another session committing while this one still holds the ORM object, fully
    loaded, so a re-select that does not overwrite it would act on stale state.
    """
    await db.refresh(row)
    await db.execute(
        update(BankTransaction)
        .where(BankTransaction.id == row.id)
        .values(**values)
        .execution_options(synchronize_session=False)
    )


async def test_write_rule_states_sees_a_manual_choice_made_behind_a_held_row(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    food = await category(db, household, "Food")
    rule = await _rule(db, household)
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1))
    await _behind_the_session(db, row, classification="excluded", triage_source="manual")
    await tx.write_rule_states(
        db, household.id, [tx.RuleState(row.id, "categorised", food, rule, None)]
    )
    assert (row.classification, row.triage_source, row.rule_id) == ("excluded", "manual", None)


async def test_an_automatic_pairing_leaves_a_side_sorted_in_between(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    await _behind_the_session(db, into, classification="excluded", triage_source="manual")
    snaps = await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    assert snaps == []
    assert (out.classification, out.transfer_peer_id) == (None, None)
    assert (into.classification, into.triage_source) == ("excluded", "manual")


async def test_an_automatic_pairing_may_complete_a_lone_transfer(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(
        db, b, "5.00", date(2026, 9, 1), classification="transfer", triage_source="manual"
    )
    snaps = await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match")
    assert {s.id for s in snaps} == {out.id, into.id}
    assert (out.transfer_peer_id, into.transfer_peer_id) == (into.id, out.id)


async def test_an_automatic_pairing_never_steals_a_paired_side(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    c = await bank_account(household, db, uid="u3")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    other = await add_tx(db, c, "-5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, other.id, into.id, source="manual")
    assert await tx.pair_transfer(db, household.id, out.id, into.id, source="transfer_match") == []
    assert (into.transfer_peer_id, other.transfer_peer_id) == (other.id, into.id)
    assert out.classification is None


async def test_restore_releases_a_peer_the_row_was_paired_with_since(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    c = await bank_account(household, db, uid="u3")
    x = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    y = await add_tx(db, b, "5.00", date(2026, 9, 1))
    z = await add_tx(db, c, "-5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, x.id, y.id, source="manual")
    undo = await tx.clear_outcome(db, household.id, [x.id])
    await tx.pair_transfer(db, household.id, y.id, z.id, source="manual")
    await tx.restore(db, household.id, undo, valid_rule_ids=set())
    assert (x.transfer_peer_id, y.transfer_peer_id) == (y.id, x.id)
    assert (z.classification, z.transfer_peer_id) == (None, None)


async def test_restore_refuses_a_row_that_is_not_booked(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "-1.00", date(2026, 9, 1), status="pending")
    snap = tx.Snapshot(row.id, "excluded", None, "manual", None, None, None)
    with pytest.raises(Conflict):
        await tx.restore(db, household.id, [snap], valid_rule_ids=set())
    assert row.classification is None


async def test_a_write_locks_the_batch_and_its_peers_in_one_ordered_statement(
    engine: AsyncEngine, household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db, uid="u1")
    b = await bank_account(household, db, uid="u2")
    out = await add_tx(db, a, "-5.00", date(2026, 9, 1))
    into = await add_tx(db, b, "5.00", date(2026, 9, 1))
    await tx.pair_transfer(db, household.id, out.id, into.id, source="manual")
    locks: list[str] = []

    def capture(_conn: object, _cursor: object, statement: str, *_: object) -> None:
        if "FOR UPDATE" in statement:
            locks.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", capture)
    try:
        await tx.set_outcome(db, household.id, [out.id], classification="excluded")
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", capture)
    assert len(locks) == 1
    assert "ORDER BY bank_transaction.id" in locks[0]
    assert (into.classification, into.transfer_peer_id) == (None, None)


async def test_manual_month_set_reset_and_snapshot(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "40.00", date(2026, 10, 3))
    snap = await tx.set_counts_in_month(db, household.id, row.id, date(2026, 9, 1))
    assert (snap.counts_in_month, snap.counts_in_source) == (None, None)
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (date(2026, 9, 1), "manual")
    await tx.restore(db, household.id, [snap], valid_rule_ids=set())
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (None, None)


async def test_resetting_a_manual_month_clears_it(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(
        db,
        a,
        "40.00",
        date(2026, 10, 3),
        counts_in_month=date(2026, 9, 1),
        counts_in_source="manual",
    )
    snap = await tx.set_counts_in_month(db, household.id, row.id, None)
    assert (snap.counts_in_month, snap.counts_in_source) == (date(2026, 9, 1), "manual")
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (None, None)


async def test_pending_rows_cannot_move(household: Household, db: AsyncSession) -> None:
    a = await bank_account(household, db)
    row = await add_tx(db, a, "-3.00", date(2026, 10, 3), status="pending")
    with pytest.raises(tx.PendingTransaction):
        await tx.set_counts_in_month(db, household.id, row.id, date(2026, 9, 1))


async def test_rule_months_never_overwrite_a_manual_month(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rule = await add_rule(db, household, "edp")
    mine = await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
        counts_in_month=date(2026, 4, 1),
        counts_in_source="manual",
    )
    other = await add_tx(
        db,
        a,
        "-60.00",
        date(2026, 8, 12),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
    )
    await tx.write_rule_months(
        db, household.id, [(mine.id, date(2026, 5, 1)), (other.id, date(2026, 6, 1))]
    )
    await db.refresh(mine)
    await db.refresh(other)
    assert (mine.counts_in_month, mine.counts_in_source) == (date(2026, 4, 1), "manual")
    assert (other.counts_in_month, other.counts_in_source) == (date(2026, 6, 1), "rule")


async def test_rule_months_skip_rows_no_longer_sorted_by_a_rule(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    row = await add_tx(
        db, a, "-62.00", date(2026, 7, 12), classification="excluded", triage_source="manual"
    )
    await tx.write_rule_months(db, household.id, [(row.id, date(2026, 5, 1))])
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (None, None)


async def test_a_manual_resort_drops_a_rule_month_but_keeps_a_manual_one(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rule = await add_rule(db, household, "edp")
    by_rule = await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
        counts_in_month=date(2026, 5, 1),
        counts_in_source="rule",
    )
    by_hand = await add_tx(
        db,
        a,
        "40.00",
        date(2026, 10, 3),
        counts_in_month=date(2026, 9, 1),
        counts_in_source="manual",
    )
    snaps = await tx.set_outcome(
        db, household.id, [by_rule.id, by_hand.id], classification="excluded"
    )
    await db.refresh(by_rule)
    await db.refresh(by_hand)
    assert by_rule.counts_in_month is None and by_rule.counts_in_source is None
    assert by_hand.counts_in_month == date(2026, 9, 1)
    await tx.restore(db, household.id, snaps, valid_rule_ids={rule.id})
    await db.refresh(by_rule)
    assert (by_rule.counts_in_month, by_rule.counts_in_source) == (date(2026, 5, 1), "rule")


async def test_deleting_a_rule_keeps_its_months_as_manual(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rule = await add_rule(db, household, "edp")
    row = await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
        counts_in_month=date(2026, 5, 1),
        counts_in_source="rule",
    )
    await tx.detach_rule(db, household.id, rule.id)
    await db.refresh(row)
    assert (row.counts_in_month, row.counts_in_source) == (date(2026, 5, 1), "manual")


async def test_restoring_a_rule_month_of_a_deleted_rule_makes_it_manual(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rule = await add_rule(db, household, "edp")
    row = await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
        counts_in_month=date(2026, 5, 1),
        counts_in_source="rule",
    )
    snaps = await tx.clear_outcome(db, household.id, [row.id])
    await tx.restore(db, household.id, snaps, valid_rule_ids=set())
    await db.refresh(row)
    assert (row.counts_in_source, row.triage_source) == ("manual", "manual")


async def test_pairing_and_rule_clearing_drop_rule_months(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    rule = await add_rule(db, household, "edp")
    out = await add_tx(
        db,
        a,
        "-62.00",
        date(2026, 7, 12),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
        counts_in_month=date(2026, 5, 1),
        counts_in_source="rule",
    )
    inn = await add_tx(db, a, "62.00", date(2026, 7, 13))
    await tx.pair_transfer(db, household.id, out.id, inn.id, source="manual")
    await db.refresh(out)
    assert (out.counts_in_month, out.counts_in_source) == (None, None)
    again = await add_tx(
        db,
        a,
        "-5.00",
        date(2026, 7, 14),
        classification="excluded",
        triage_source="rule",
        rule_id=rule.id,
        counts_in_month=date(2026, 5, 1),
        counts_in_source="rule",
    )
    await tx.write_rule_states(db, household.id, [tx.RuleState(again.id, None, None, None, None)])
    await db.refresh(again)
    assert (again.counts_in_month, again.counts_in_source) == (None, None)


async def test_rule_owned_rows_filters_by_rule_and_ids(
    household: Household, db: AsyncSession
) -> None:
    a = await bank_account(household, db)
    r1 = await add_rule(db, household, "a")
    r2 = await add_rule(db, household, "b")
    one = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 1),
        classification="excluded",
        triage_source="rule",
        rule_id=r1.id,
    )
    two = await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 2),
        classification="excluded",
        triage_source="rule",
        rule_id=r2.id,
    )
    await add_tx(
        db, a, "-1.00", date(2026, 7, 3), classification="excluded", triage_source="manual"
    )
    await add_tx(
        db,
        a,
        "-1.00",
        date(2026, 7, 4),
        status="pending",
        classification="excluded",
        triage_source="rule",
        rule_id=r1.id,
    )
    both = await tx.rule_owned_rows(db, household.id)
    assert {r.id for r in both} == {one.id, two.id}
    assert [r.id for r in await tx.rule_owned_rows(db, household.id, rule_id=r1.id)] == [one.id]
    assert [r.id for r in await tx.rule_owned_rows(db, household.id, ids=[two.id])] == [two.id]
    assert await tx.rule_owned_rows(db, household.id, ids=[]) == []
