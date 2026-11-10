"""What banking exposes for net worth: the household's own accounts and balances, never a
child's. Every figure is invented."""

from __future__ import annotations

from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from tests.modules.expenses.conftest import bank_account

D = Decimal


async def _child(db: AsyncSession, household: Household) -> HouseholdChild:
    child = HouseholdChild(household_id=household.id, name="Kiddo")
    db.add(child)
    await db.flush()
    return child


async def _balance(db: AsyncSession, account: Account, amount: str, at: datetime) -> None:
    db.add(
        AccountBalance(
            account_id=account.id,
            amount=D(amount),
            currency="EUR",
            balance_type="CLBD",
            reference_date=None,
            source="provider",
            captured_at=at,
        )
    )
    await db.flush()


async def _accounts(db: AsyncSession, household: Household) -> tuple[Account, Account, Account]:
    """A joint account, one archived, and one in a child's name."""
    child = await _child(db, household)
    joint = await bank_account(household, db, name="Joint", uid="u1")
    old = await bank_account(household, db, name="Old savings", uid="u2")
    theirs = await bank_account(household, db, name="Kiddo current", uid="u3")
    theirs.owner_child_id = child.id
    old.archived_at = datetime(2026, 10, 20, tzinfo=UTC)
    await db.flush()
    return joint, old, theirs


async def test_balances_as_of_household_only_skips_children(
    household: Household, db: AsyncSession
) -> None:
    joint, _old, theirs = await _accounts(db, household)
    at = datetime(2026, 9, 20, tzinfo=UTC)
    await _balance(db, joint, "800", at)
    await _balance(db, theirs, "40", at)
    day = date(2026, 9, 30)
    everyone = await banking.balances_as_of(db, household.id, day)
    assert {b.account_id for b in everyone} == {joint.id, theirs.id}
    own = await banking.balances_as_of(db, household.id, day, household_only=True)
    assert [(b.account_id, b.amount) for b in own] == [(joint.id, D("800"))]


async def test_household_account_ids_keeps_archived_drops_children(
    household: Household, db: AsyncSession
) -> None:
    joint, old, _theirs = await _accounts(db, household)
    assert await banking.household_account_ids(db, household.id) == {joint.id, old.id}


async def test_household_balances_now_skips_children_and_archived(
    household: Household, db: AsyncSession
) -> None:
    joint, old, theirs = await _accounts(db, household)
    bare = await bank_account(household, db, name="No balance yet", uid="u4")
    await _balance(db, joint, "100", datetime(2026, 10, 1, tzinfo=UTC))
    await _balance(db, joint, "120", datetime(2026, 10, 5, tzinfo=UTC))
    await _balance(db, old, "50", datetime(2026, 10, 1, tzinfo=UTC))
    await _balance(db, theirs, "40", datetime(2026, 10, 1, tzinfo=UTC))
    got = await banking.household_balances_now(db, household.id)
    assert got == [banking.CurrentBalance(joint.id, "Joint", D("120"), "EUR")]
    assert bare.id not in {b.account_id for b in got}


async def test_first_balance_day(household: Household, db: AsyncSession) -> None:
    assert await banking.first_balance_day(db, household.id) is None
    joint, old, theirs = await _accounts(db, household)
    await _balance(db, theirs, "40", datetime(2026, 1, 3, 10, tzinfo=UTC))  # a child's: ignored
    await _balance(db, joint, "100", datetime(2026, 5, 9, 23, 30, tzinfo=UTC))
    await _balance(db, old, "50", datetime(2026, 6, 1, tzinfo=UTC))
    assert await banking.first_balance_day(db, household.id) == date(2026, 5, 9)
