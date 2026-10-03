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
