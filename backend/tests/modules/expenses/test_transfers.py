from __future__ import annotations

import uuid
from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.expenses import transfers
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account


async def test_an_unambiguous_pair_is_classified_as_a_transfer(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, name="CGD", uid="u1")
    rev = await bank_account(household, db, name="Revolut", uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    into = await add_tx(db, rev, "500.00", date(2026, 9, 27))
    assert await transfers.pair_transfers(db, household.id, [out.id, into.id]) == 1
    assert (out.classification, out.triage_source, out.transfer_peer_id) == (
        "transfer",
        "transfer_match",
        into.id,
    )
    assert into.transfer_peer_id == out.id


async def test_ambiguity_on_either_side_leaves_both_unsorted(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    await add_tx(db, rev, "500.00", date(2026, 9, 26))
    await add_tx(db, rev, "500.00", date(2026, 9, 27))
    assert await transfers.pair_transfers(db, household.id, [out.id]) == 0
    assert out.classification is None


async def test_the_reverse_side_must_also_be_unambiguous(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    first = await add_tx(db, cgd, "-500.00", date(2026, 9, 20))
    await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    into = await add_tx(db, rev, "500.00", date(2026, 9, 23))
    # `first` sees one candidate, but `into` sees two (3 days either way).
    assert await transfers.pair_transfers(db, household.id, [first.id]) == 0
    assert into.classification is None


async def test_a_one_sided_rule_transfer_gets_its_peer(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = await add_tx(
        db, cgd, "-50.00", date(2026, 9, 1), classification="transfer", triage_source="rule"
    )
    into = await add_tx(db, rev, "50.00", date(2026, 9, 2))
    assert await transfers.pair_transfers(db, household.id, [into.id]) == 1
    assert out.transfer_peer_id == into.id


async def test_possible_transfers_offer_the_closest_candidate(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, name="Revolut", uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    near = await add_tx(db, rev, "500.00", date(2026, 9, 26))
    await add_tx(db, rev, "500.00", date(2026, 9, 28))
    rows = await tx.rows_by_ids(db, household.id, [out.id])
    found = await transfers.possible_transfers(db, household.id, rows)
    assert found[out.id].id == near.id and found[out.id].account_name == "Revolut"


async def test_check_pair_rejects_non_matching_rows(household: Household, db: AsyncSession) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    wrong = await add_tx(db, rev, "499.00", date(2026, 9, 26))
    with pytest.raises(Conflict):
        await transfers.check_pair(db, household.id, out.id, wrong.id)


async def test_check_pair_accepts_a_matching_row(household: Household, db: AsyncSession) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    into = await add_tx(db, rev, "500.00", date(2026, 9, 27))
    await transfers.check_pair(db, household.id, out.id, into.id)


async def test_check_pair_rejects_a_row_paired_with_itself(
    household: Household, db: AsyncSession
) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26))
    await add_tx(db, rev, "500.00", date(2026, 9, 26))
    with pytest.raises(Conflict):
        await transfers.check_pair(db, household.id, out.id, out.id)


async def test_check_pair_rejects_an_unknown_row(household: Household, db: AsyncSession) -> None:
    with pytest.raises(NotFound):
        await transfers.check_pair(db, household.id, uuid.uuid4(), uuid.uuid4())


async def test_check_pair_rejects_a_pending_row(household: Household, db: AsyncSession) -> None:
    cgd = await bank_account(household, db, uid="u1")
    rev = await bank_account(household, db, uid="u2")
    out = await add_tx(db, cgd, "-500.00", date(2026, 9, 26), status="pending")
    into = await add_tx(db, rev, "500.00", date(2026, 9, 26))
    with pytest.raises(tx.PendingTransaction):
        await transfers.check_pair(db, household.id, out.id, into.id)
