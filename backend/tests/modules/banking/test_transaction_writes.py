from __future__ import annotations

import uuid
from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import NotFound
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
