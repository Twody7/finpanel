"""Edit units shared between the household and its children: a unit edit in a household account
whose `children` carry each child's own change, so units move from the household to a child (or
back) in one save, with no cash.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown. Names and figures are
invented.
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

from finpanel.core.errors import Conflict
from finpanel.modules.banking import service as banking
from finpanel.modules.banking.models import Account, AccountBalance
from finpanel.modules.household.models import Household, HouseholdChild
from finpanel.modules.investments import instruments, ledger
from finpanel.modules.investments.models import Holding, Instrument
from finpanel.modules.investments.schemas import EntryIn
from tests.modules.investments.conftest import listing as make_listing

ACTOR = uuid.uuid4()
DAY = date(2026, 10, 21)
EARLIER = date(2026, 10, 1)


def _edit(**over: Any) -> EntryIn:
    values: dict[str, Any] = {
        "type": "adjust",
        "instrument_id": uuid.uuid4(),
        "account_id": uuid.uuid4(),
        "day": DAY,
        "units": Decimal("0"),
        "children": [{"child_id": uuid.uuid4(), "units": "2"}],
    }
    values.update(over)
    return EntryIn(**values)


# The schema


def test_an_edit_shared_with_a_child_may_change_the_accounts_total_by_nothing() -> None:
    entry = _edit()
    assert entry.units == 0 and entry.children[0].units == Decimal(2)
    # A child's part of an edit is signed: units going back to the household.
    assert _edit(children=[{"child_id": uuid.uuid4(), "units": "-2"}]).children[0].units == -2


def test_an_edit_with_no_children_still_changes_something() -> None:
    with pytest.raises(ValidationError):
        _edit(children=[])


@pytest.mark.parametrize(
    "over",
    [
        # A child whose units don't change has no part in it.
        {"children": [{"child_id": uuid.UUID(int=1), "units": "0"}]},
        # Each child once.
        {
            "children": [
                {"child_id": uuid.UUID(int=1), "units": "1"},
                {"child_id": uuid.UUID(int=1), "units": "1"},
            ]
        },
        # A child's own edit isn't shared again.
        {"owner_child_id": uuid.uuid4()},
        # Never a price.
        {"price": Decimal("10")},
    ],
)
def test_a_shared_edit_is_refused_when(over: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _edit(**over)


@pytest.mark.parametrize("units", ["0", "-1"])
def test_a_childs_part_of_a_buy_is_still_above_zero(units: str) -> None:
    with pytest.raises(ValidationError):
        EntryIn(
            type="buy",
            instrument_id=uuid.uuid4(),
            account_id=uuid.uuid4(),
            day=DAY,
            units=Decimal("3"),
            children=[{"child_id": uuid.uuid4(), "units": units}],
        )


def test_a_sale_is_never_shared() -> None:
    with pytest.raises(ValidationError):
        EntryIn(
            type="sell",
            instrument_id=uuid.uuid4(),
            account_id=uuid.uuid4(),
            day=DAY,
            units=Decimal("3"),
            children=[{"child_id": uuid.uuid4(), "units": "1"}],
        )


# The ledger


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
async def mira(household: Household, db: AsyncSession) -> HouseholdChild:
    return await _child(db, household, "Mira")


@pytest.fixture
async def leo(household: Household, db: AsyncSession) -> HouseholdChild:
    return await _child(db, household, "Leo")


def _entry(account: Account, instrument: Instrument, **over: Any) -> EntryIn:
    values: dict[str, Any] = {
        "type": "adjust",
        "instrument_id": instrument.id,
        "account_id": account.id,
        "day": DAY,
        "units": Decimal("0"),
    }
    values.update(over)
    return EntryIn(**values)


async def _record(
    db: AsyncSession, household: Household, entry: EntryIn, *, children_on: bool = True
) -> ledger.RecordResult:
    return await ledger.record(db, ACTOR, household.id, entry, children_on=children_on)


async def _buy(
    db: AsyncSession,
    household: Household,
    account: Account,
    instrument: Instrument,
    units: str,
    *,
    day: date = EARLIER,
    children: list[dict[str, Any]] | None = None,
) -> None:
    await _record(
        db,
        household,
        _entry(
            account,
            instrument,
            type="buy",
            day=day,
            units=Decimal(units),
            price=Decimal("10"),
            children=children or [],
        ),
    )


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


async def _balances(db: AsyncSession, account: Account) -> int:
    return int(
        (
            await db.execute(select(func.count()).where(AccountBalance.account_id == account.id))
        ).scalar_one()
    )


async def test_units_move_from_the_household_to_a_child_with_no_cash(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "10")
    cash, balances = await banking.manual_balance(db, broker.id), await _balances(db, broker)

    move = _entry(broker, listing, children=[{"child_id": mira.id, "units": "2"}])
    result = await _record(db, household, move)

    ours, theirs = result.entries
    assert (ours.owner_child_id, ours.units, ours.type) == (None, Decimal(-2), "adjust")
    assert (theirs.owner_child_id, theirs.units, theirs.type) == (mira.id, Decimal(2), "adjust")
    # One save: written together, in one holding.
    assert ours.created_at == theirs.created_at and ours.holding_id == theirs.holding_id
    # A move between owners is no trade: even cash at a broker stays as it was.
    assert result.cash is None
    assert ours.cash_amount is None and theirs.cash_amount is None
    assert await banking.manual_balance(db, broker.id) == cash
    assert await _balances(db, broker) == balances
    assert await _units(db, broker, listing, None) == Decimal(8)
    assert await _units(db, broker, listing, mira.id) == Decimal(2)


async def test_units_move_back_from_a_child_to_the_household(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "5", children=[{"child_id": mira.id, "units": "3"}])
    back = _entry(broker, listing, children=[{"child_id": mira.id, "units": "-3"}])
    ours, theirs = (await _record(db, household, back)).entries
    assert (ours.owner_child_id, ours.units) == (None, Decimal(3))
    assert (theirs.owner_child_id, theirs.units) == (mira.id, Decimal(-3))
    assert await _units(db, broker, listing, None) == Decimal(5)
    assert await _units(db, broker, listing, mira.id) == Decimal(0)


async def test_a_correction_of_a_childs_units_alone_writes_one_entry(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "5", children=[{"child_id": mira.id, "units": "3"}])
    # Mira 3 → 3.5, the household's 2 unchanged: the account's total moves by 0.5.
    fix = _entry(
        broker, listing, units=Decimal("0.5"), children=[{"child_id": mira.id, "units": "0.5"}]
    )
    (theirs,) = (await _record(db, household, fix)).entries
    assert (theirs.owner_child_id, theirs.units) == (mira.id, Decimal("0.5"))
    assert await _units(db, broker, listing, None) == Decimal(2)
    assert await _units(db, broker, listing, mira.id) == Decimal("3.5")


async def test_one_save_can_change_every_owner(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
    leo: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "10")
    split = _entry(
        broker,
        listing,
        units=Decimal("1"),
        children=[
            {"child_id": mira.id, "units": "2"},
            {"child_id": leo.id, "units": "1"},
        ],
    )
    entries = (await _record(db, household, split)).entries
    assert [(e.owner_child_id, e.units) for e in entries] == [
        (None, Decimal(-2)),
        (mira.id, Decimal(2)),
        (leo.id, Decimal(1)),
    ]


async def test_the_household_cannot_give_more_than_it_holds(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "1")
    move = _entry(broker, listing, children=[{"child_id": mira.id, "units": "2"}])
    with pytest.raises(Conflict) as caught:
        await _record(db, household, move)
    assert caught.value.detail == "You hold 1 there"
    with pytest.raises(Conflict):
        await ledger.preview(db, household.id, move, children_on=True)


async def test_a_child_cannot_give_back_more_than_they_hold_and_is_named(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "5", children=[{"child_id": mira.id, "units": "1"}])
    back = _entry(broker, listing, children=[{"child_id": mira.id, "units": "-2"}])
    with pytest.raises(Conflict) as caught:
        await _record(db, household, back)
    assert caught.value.detail == "Mira holds 1 there"
    # The form routes it by the child's id, never by reading the words.
    assert caught.value.extra == {"child_id": str(mira.id)}
    # On a day before the child's units came: dated, the child named, and the next step an
    # edit's (no buy to record for units that came by a move).
    early = _entry(
        broker, listing, day=date(2026, 9, 1), children=[{"child_id": mira.id, "units": "-1"}]
    )
    with pytest.raises(Conflict) as caught:
        await _record(db, household, early)
    assert caught.value.detail == (
        "Mira held 0 there on that date: take off less, or change the date"
    )
    assert caught.value.extra == {"child_id": str(mira.id)}
    assert await _units(db, broker, listing, mira.id) == Decimal(1)


async def test_a_childs_units_a_later_entry_needs_are_named_as_theirs(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "5", children=[{"child_id": mira.id, "units": "2"}])
    # Mira gives 2 back on the 15th and gets 2 again later: on the 15th she needs all of hers.
    for day, units in ((date(2026, 10, 15), "-2"), (DAY, "2")):
        moved = _entry(broker, listing, day=day, children=[{"child_id": mira.id, "units": units}])
        await _record(db, household, moved)
    early = _entry(
        broker, listing, day=date(2026, 10, 10), children=[{"child_id": mira.id, "units": "-1"}]
    )
    with pytest.raises(Conflict) as caught:
        await _record(db, household, early)
    assert caught.value.detail == (
        "Later sales or edits need some of Mira's units: on that date at most 0 can be taken there"
    )


async def test_the_households_dated_refusal_in_a_shared_edit_keeps_its_words(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "3")
    # A sale on the 15th needs all 3 (3 more come later): moving 2 to Mira before it would
    # leave it short.
    sale = _entry(broker, listing, type="sell", units=Decimal("3"), day=date(2026, 10, 15))
    await _record(db, household, sale)
    await _buy(db, household, broker, listing, "3", day=DAY)
    move = _entry(
        broker, listing, day=date(2026, 10, 10), children=[{"child_id": mira.id, "units": "2"}]
    )
    with pytest.raises(Conflict) as caught:
        await _record(db, household, move)
    assert caught.value.detail == (
        "Later sales or edits need some of these units: on that date you can take at most 0 there"
    )
    assert caught.value.extra == {}


async def test_a_childs_own_dated_refusal_names_them_too(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    """The child's page: their own edit or sale, refused on a day they held too few."""
    await _buy(db, household, broker, listing, "3", children=[{"child_id": mira.id, "units": "1"}])
    early = date(2026, 9, 1)
    edit = _entry(broker, listing, owner_child_id=mira.id, units=Decimal("-1"), day=early)
    with pytest.raises(Conflict) as caught:
        await _record(db, household, edit)
    assert caught.value.detail == (
        "Mira held 0 there on that date: take off less, or change the date"
    )
    sale = _entry(
        broker, listing, type="sell", owner_child_id=mira.id, units=Decimal("1"), day=early
    )
    with pytest.raises(Conflict) as caught:
        await _record(db, household, sale)
    assert caught.value.detail == (
        "Mira held 0 there on that date: pick a later date, or record the buy first"
    )
    # Beyond what they hold today: the words the form puts in its own.
    with pytest.raises(Conflict) as caught:
        await _record(
            db, household, _entry(broker, listing, owner_child_id=mira.id, units=Decimal("-2"))
        )
    assert caught.value.detail == "You hold 1 there"


async def test_taking_from_a_child_where_nothing_is_held_names_the_child(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    back = _entry(broker, listing, children=[{"child_id": mira.id, "units": "-1"}])
    with pytest.raises(Conflict) as caught:
        await _record(db, household, back)
    assert caught.value.detail == "Mira holds 0 there"
    assert caught.value.extra == {"child_id": str(mira.id)}


async def test_a_shared_edit_needs_children_on_and_a_household_account(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "4")
    move = _entry(broker, listing, children=[{"child_id": mira.id, "units": "2"}])
    with pytest.raises(Conflict) as caught:
        await _record(db, household, move, children_on=False)
    assert caught.value.detail == ledger.CHILDREN_OFF

    theirs = await banking.create_manual_account(
        db,
        household_id=household.id,
        actor_id=ACTOR,
        display_name="Mira savings",
        manual_kind="broker_cash",
        currency="EUR",
        amount=Decimal("0"),
    )
    theirs.owner_child_id = mira.id
    await db.flush()
    in_name = _entry(theirs, listing, children=[{"child_id": mira.id, "units": "2"}])
    with pytest.raises(Conflict) as caught:
        await _record(db, household, in_name)
    assert caught.value.detail == "This account is in Mira's name: everything in it is theirs"

    kraken = Account(
        household_id=household.id,
        kind="exchange",
        provider_name="Kraken",
        display_name="Kraken",
        currency="EUR",
        in_expenses=False,
    )
    db.add(kraken)
    await db.flush()
    at_kraken = _entry(kraken, listing, children=[{"child_id": mira.id, "units": "2"}])
    with pytest.raises(Conflict) as caught:
        await _record(db, household, at_kraken)
    assert caught.value.detail == ledger.FROM_KRAKEN
    assert await _units(db, broker, listing, None) == Decimal(4)


async def test_the_preview_says_what_each_owner_will_hold(
    household: Household,
    db: AsyncSession,
    broker: Account,
    listing: Instrument,
    mira: HouseholdChild,
    leo: HouseholdChild,
) -> None:
    await _buy(db, household, broker, listing, "10", children=[{"child_id": mira.id, "units": "1"}])
    move = _entry(
        broker,
        listing,
        children=[
            {"child_id": mira.id, "units": "2"},
            {"child_id": leo.id, "units": "0.5"},
        ],
    )
    out = await ledger.preview(db, household.id, move, children_on=True)
    assert out.units_after == Decimal("6.5")
    assert out.children_after == ((mira.id, Decimal(3)), (leo.id, Decimal("0.5")))
    assert out.cash is None
    # A plain edit says nothing of children.
    plain = _entry(broker, listing, units=Decimal("1"))
    assert (await ledger.preview(db, household.id, plain, children_on=True)).children_after == ()
