"""The ledger with children: a buy split between the household and its children, a child's own
entries, and the accounts in a child's name.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown.
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import instruments, ledger
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from finpanel.modules.investments.schemas import DeletedEntry, EntryIn
from tests.modules.investments.conftest import listing as make_listing

ACTOR = uuid.uuid4()
DAY = date(2026, 10, 21)


@pytest.fixture
async def broker(household: Household, db: AsyncSession) -> Account:
    return await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Test broker",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("1000.0000"),
    )


@pytest.fixture
async def listing(household: Household, db: AsyncSession) -> Instrument:
    return await instruments.get_or_create_instrument(db, household.id, make_listing())


async def _child(db: AsyncSession, household: Household, name: str) -> HouseholdChild:
    child = HouseholdChild(household_id=household.id, name=name)
    db.add(child)
    await db.flush()
    return child


@pytest.fixture
async def child(household: Household, db: AsyncSession) -> HouseholdChild:
    return await _child(db, household, "Alex")


@pytest.fixture
async def other_child(household: Household, db: AsyncSession) -> HouseholdChild:
    return await _child(db, household, "Sam")


async def _owned_account(
    db: AsyncSession, household: Household, owner: HouseholdChild, name: str = "Alex savings"
) -> Account:
    account = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name=name,
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("500.0000"),
    )
    account.owner_child_id = owner.id
    await db.flush()
    return account


def _entry(account: Account, instrument: Instrument, **over: Any) -> EntryIn:
    values: dict[str, Any] = {
        "type": "buy",
        "instrument_id": instrument.id,
        "account_id": account.id,
        "day": DAY,
        "units": Decimal("3"),
        "price": Decimal("100"),
        "fees": Decimal("1.50"),
    }
    values.update(over)
    return EntryIn(**values)


async def _record(
    db: AsyncSession, household: Household, entry: EntryIn, *, children_on: bool = True
) -> ledger.RecordResult:
    return await ledger.record(db, ACTOR, household.id, entry, children_on=children_on)


async def _balances(db: AsyncSession, account: Account) -> int:
    return int(
        (
            await db.execute(select(func.count()).where(AccountBalance.account_id == account.id))
        ).scalar_one()
    )


async def _cash(db: AsyncSession, account: Account) -> Decimal:
    return await banking.manual_balance(db, account.id)


async def _units(
    db: AsyncSession, account: Account, instrument: Instrument, owner: uuid.UUID | None
) -> Decimal:
    holding = (
        await db.execute(
            select(Holding).where(
                Holding.account_id == account.id, Holding.instrument_id == instrument.id
            )
        )
    ).scalar_one()
    return await ledger.units_held(db, holding.id, owner)


# A buy split between the household and a child


async def test_a_buy_split_with_a_child_records_two_entries_and_one_cash_move(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    before = await _balances(db, broker)
    entry = _entry(broker, listing, children=[{"child_id": child.id, "units": "1"}])
    result = await _record(db, household, entry)

    ours, theirs = result.entries
    assert (ours.owner_child_id, ours.units) == (None, Decimal(2))
    assert (theirs.owner_child_id, theirs.units) == (child.id, Decimal(1))
    assert ours.holding_id == theirs.holding_id
    assert ours.price == theirs.price == Decimal(100)
    # 3 x 100 + 1.50: one move for the whole buy, its fees shared by units.
    assert result.cash == ledger.CashMove(
        broker.id, Decimal("-301.5000"), "EUR", Decimal("698.5000")
    )
    assert await _balances(db, broker) == before + 1
    assert await _cash(db, broker) == Decimal("698.5000")
    assert (ours.fees, theirs.fees) == (Decimal("1.0000"), Decimal("0.5000"))
    assert (ours.cash_amount, theirs.cash_amount) == (Decimal("-201.0000"), Decimal("-100.5000"))
    assert await _units(db, broker, listing, None) == Decimal(2)
    assert await _units(db, broker, listing, child.id) == Decimal(1)


async def test_shares_that_do_not_divide_evenly_still_add_up_to_the_buy(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
    other_child: HouseholdChild,
) -> None:
    entry = _entry(
        broker,
        listing,
        price=Decimal("10"),
        fees=Decimal("1"),
        children=[
            {"child_id": child.id, "units": "1"},
            {"child_id": other_child.id, "units": "1"},
        ],
    )
    result = await _record(db, household, entry)
    assert [e.owner_child_id for e in result.entries] == [None, child.id, other_child.id]
    assert sum(e.cash_amount or 0 for e in result.entries) == Decimal("-31.0000")
    assert sum(e.fees or 0 for e in result.entries) == Decimal("1.0000")
    assert result.cash is not None and result.cash.amount == Decimal("-31.0000")


async def test_a_buy_wholly_for_children_records_no_household_entry(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    entry = _entry(broker, listing, children=[{"child_id": child.id, "units": "3"}])
    result = await _record(db, household, entry)
    (theirs,) = result.entries
    assert (theirs.owner_child_id, theirs.units) == (child.id, Decimal(3))
    assert theirs.cash_amount == Decimal("-301.5000")
    assert await _cash(db, broker) == Decimal("698.5000")


@pytest.mark.parametrize(
    "children",
    [
        # More than the buy.
        [{"units": "4"}],
        # One child twice.
        [{"units": "1"}, {"units": "1"}],
    ],
)
def test_child_units_cannot_exceed_the_buy_or_repeat_a_child(
    children: list[dict[str, str]],
) -> None:
    child_id = uuid.uuid4()
    with pytest.raises(ValidationError):
        EntryIn(
            type="buy",
            instrument_id=uuid.uuid4(),
            account_id=uuid.uuid4(),
            day=DAY,
            units=Decimal("3"),
            children=[{"child_id": child_id, **c} for c in children],
        )


def test_a_sale_is_not_split() -> None:
    # A unit edit is shared with children too: test_ledger_children_edit.
    with pytest.raises(ValidationError):
        EntryIn(
            type="sell",
            instrument_id=uuid.uuid4(),
            account_id=uuid.uuid4(),
            day=DAY,
            units=Decimal("3"),
            children=[{"child_id": uuid.uuid4(), "units": "1"}],
        )


def test_a_childs_own_entry_is_not_split_again() -> None:
    with pytest.raises(ValidationError):
        EntryIn(
            type="buy",
            instrument_id=uuid.uuid4(),
            account_id=uuid.uuid4(),
            day=DAY,
            units=Decimal("3"),
            owner_child_id=uuid.uuid4(),
            children=[{"child_id": uuid.uuid4(), "units": "1"}],
        )


async def test_child_units_cannot_exceed_the_buy(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    with pytest.raises(ValidationError):
        _entry(broker, listing, children=[{"child_id": child.id, "units": "3.0000000001"}])
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_children_are_refused_while_switched_off(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    split = _entry(broker, listing, children=[{"child_id": child.id, "units": "1"}])
    with pytest.raises(Conflict):
        await _record(db, household, split, children_on=False)
    theirs = _entry(broker, listing, owner_child_id=child.id)
    with pytest.raises(Conflict):
        await _record(db, household, theirs, children_on=False)
    with pytest.raises(Conflict):
        await ledger.preview(db, household.id, theirs, children_on=False)
    assert await _cash(db, broker) == Decimal("1000.0000")


async def test_a_child_of_another_household_is_not_found(
    household: Household, db: AsyncSession, broker: Account, listing: Instrument
) -> None:
    stranger = uuid.uuid4()
    with pytest.raises(NotFound):
        await _record(
            db, household, _entry(broker, listing, children=[{"child_id": stranger, "units": "1"}])
        )
    with pytest.raises(NotFound):
        await _record(db, household, _entry(broker, listing, owner_child_id=stranger))


# A child's own entries


async def test_a_child_buys_and_sells_their_own_units_in_the_households_account(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    await _record(db, household, _entry(broker, listing, fees=None))
    await _record(db, household, _entry(broker, listing, owner_child_id=child.id, units=Decimal(1)))
    # The household's 3 aren't theirs to sell.
    with pytest.raises(Conflict, match="You hold 1 there"):
        await _record(
            db,
            household,
            _entry(broker, listing, type="sell", owner_child_id=child.id, units=Decimal(2)),
        )
    preview = await ledger.preview(
        db,
        household.id,
        _entry(broker, listing, type="sell", owner_child_id=child.id, units=Decimal(1)),
        children_on=True,
    )
    assert preview.units_after == Decimal(0)


async def test_a_childs_entry_inside_another_childs_account_is_refused(
    household: Household,
    db: AsyncSession,
    listing: Instrument,
    child: HouseholdChild,
    other_child: HouseholdChild,
) -> None:
    theirs = await _owned_account(db, household, child)
    with pytest.raises(Conflict, match="in Alex's name"):
        await _record(db, household, _entry(theirs, listing, owner_child_id=other_child.id))
    # Nor the household's own, nor a split: everything in that account is Alex's.
    with pytest.raises(Conflict, match="in Alex's name"):
        await _record(db, household, _entry(theirs, listing))
    with pytest.raises(Conflict, match="in Alex's name"):
        await _record(
            db,
            household,
            _entry(theirs, listing, children=[{"child_id": other_child.id, "units": "1"}]),
        )
    assert await _cash(db, theirs) == Decimal("500.0000")


async def test_a_child_trades_everything_in_their_own_account(
    household: Household,
    db: AsyncSession,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    theirs = await _owned_account(db, household, child)
    # Units recorded while the account was still the household's: theirs now, by the account.
    holding = Holding(account_id=theirs.id, instrument_id=listing.id, source="manual")
    db.add(holding)
    await db.flush()
    db.add(
        LedgerEntry(
            holding_id=holding.id,
            owner_child_id=None,
            day=date(2026, 10, 1),
            type="buy",
            units=Decimal(2),
            source="manual",
        )
    )
    await db.flush()

    buy = await _record(db, household, _entry(theirs, listing, owner_child_id=child.id, fees=None))
    # The account decides whose it is: stored as the account's, so it follows the account.
    assert buy.entries[0].owner_child_id is None
    assert await _cash(db, theirs) == Decimal("200.0000")
    sale = _entry(theirs, listing, type="sell", owner_child_id=child.id, units=Decimal(5))
    preview = await ledger.preview(db, household.id, sale, children_on=True)
    assert preview.units_after == Decimal(0)
    await _record(db, household, sale)
    assert await _units(db, theirs, listing, None) == Decimal(0)


# Undo


async def test_a_childs_entry_is_deleted_and_put_back_from_their_view(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    result = await _record(
        db, household, _entry(broker, listing, children=[{"child_id": child.id, "units": "1"}])
    )
    _, theirs = result.entries
    with pytest.raises(NotFound):
        await ledger.delete_entry(db, ACTOR, household.id, theirs.id)
    deleted = await ledger.delete_entry(db, ACTOR, household.id, theirs.id, child.id)
    assert deleted.owner_child_id == child.id
    assert await _cash(db, broker) == Decimal("799.0000")
    restored = await ledger.restore_entry(
        db, ACTOR, household.id, deleted, child.id, children_on=True
    )
    assert (restored.id, restored.owner_child_id) == (theirs.id, child.id)
    assert await _cash(db, broker) == Decimal("698.5000")


async def test_an_undo_cannot_put_another_childs_entry_into_a_childs_account(
    household: Household,
    db: AsyncSession,
    listing: Instrument,
    child: HouseholdChild,
    other_child: HouseholdChild,
) -> None:
    theirs = await _owned_account(db, household, child)
    (entry,) = (
        await _record(db, household, _entry(theirs, listing, owner_child_id=child.id))
    ).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, entry.id, child.id)
    forged = DeletedEntry(**{**deleted.model_dump(), "owner_child_id": other_child.id})
    with pytest.raises(Conflict, match="in Alex's name"):
        await ledger.restore_entry(db, ACTOR, household.id, forged, child.id, children_on=True)
    stranger = DeletedEntry(**{**deleted.model_dump(), "owner_child_id": uuid.uuid4()})
    with pytest.raises((Conflict, NotFound)):
        await ledger.restore_entry(db, ACTOR, household.id, stranger, child.id, children_on=True)


# Undoing a save (Ruling 54)


async def test_undoing_a_split_buy_takes_back_every_entry_and_moves_the_cash_once(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
    other_child: HouseholdChild,
) -> None:
    entry = _entry(
        broker,
        listing,
        price=Decimal("10"),
        fees=Decimal("1"),
        children=[
            {"child_id": child.id, "units": "1"},
            {"child_id": other_child.id, "units": "1"},
        ],
    )
    result = await _record(db, household, entry)
    ids = [e.id for e in result.entries]
    balances = await _balances(db, broker)

    deleted = await ledger.undo_save(db, ACTOR, household.id, ids)
    assert [d.id for d in deleted] == ids
    assert [d.owner_child_id for d in deleted] == [None, child.id, other_child.id]
    assert (await db.execute(select(func.count()).select_from(LedgerEntry))).scalar_one() == 0
    assert await _cash(db, broker) == Decimal("1000.0000")
    # One move back, for the whole buy.
    assert await _balances(db, broker) == balances + 1


async def test_a_save_is_undone_from_its_own_view(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    """Whole saves, as separate transactions, are tested through the API (test_children)."""
    split = _entry(broker, listing, children=[{"child_id": child.id, "units": "1"}])
    ours, theirs = (await _record(db, household, split)).entries
    # From the child's view, the household's remainder isn't theirs to take back.
    with pytest.raises(NotFound):
        await ledger.undo_save(db, ACTOR, household.id, [ours.id, theirs.id], child.id)
    assert await _units(db, broker, listing, None) == Decimal(2)
    assert await _units(db, broker, listing, child.id) == Decimal(1)
    # From the household's view, the whole split goes.
    await ledger.undo_save(db, ACTOR, household.id, [ours.id, theirs.id])
    assert await _units(db, broker, listing, child.id) == Decimal(0)


# Restoring while children are off (review I1)


async def test_a_childs_entry_is_not_put_back_while_children_are_off(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
) -> None:
    (mine,) = (
        await _record(db, household, _entry(broker, listing, owner_child_id=child.id))
    ).entries
    deleted = await ledger.delete_entry(db, ACTOR, household.id, mine.id, child.id)
    with pytest.raises(Conflict, match="Turn children's savings on first"):
        await ledger.restore_entry(db, ACTOR, household.id, deleted, child.id)
    restored = await ledger.restore_entry(
        db, ACTOR, household.id, deleted, child.id, children_on=True
    )
    assert restored.owner_child_id == child.id


# Another child's old entries in an account now in a child's name (review I2)


async def test_another_childs_old_entries_count_for_nobody_in_a_childs_account(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    child: HouseholdChild,
    other_child: HouseholdChild,
) -> None:
    from finpanel.modules.investments import valuation

    # Sam bought and sold at the household's broker, which then became Alex's.
    bought = _entry(broker, listing, owner_child_id=other_child.id, units=Decimal(2), fees=None)
    (sam_buy,) = (await _record(db, household, bought)).entries
    sold = _entry(
        broker, listing, type="sell", owner_child_id=other_child.id, units=Decimal(2), fees=None
    )
    await _record(db, household, sold)
    await _record(db, household, _entry(broker, listing, units=Decimal(1), fees=None))
    broker.owner_child_id = child.id
    await db.flush()

    # Alex's: the household's 1, never Sam's history.
    scopes = await valuation.scope(db, household.id, child.id)
    listed = await valuation.owner_entries(db, scopes, child.id)
    assert [e.owner_child_id for e in listed] == [None]
    positions = await valuation.positions(db, household.id, child.id, DAY)
    assert [p.units for p in positions.lines] == [Decimal(1)]
    # Nor can Alex's view delete them, or sell more than the 1.
    with pytest.raises(NotFound):
        await ledger.delete_entry(db, ACTOR, household.id, sam_buy.id, child.id)
    with pytest.raises(Conflict, match="You hold 1 there"):
        await _record(
            db,
            household,
            _entry(broker, listing, type="sell", owner_child_id=child.id, units=Decimal(2)),
        )
