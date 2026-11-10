"""The ledger: buys, sales and unit edits recorded by hand, and the broker cash they move.

A holding's units are the sum of its entries, per owner: the household's own (no child) and
each child's. In an account in a child's name everything is that child's: its entries are
stored with no owner of their own (the account decides, `valuation.owner_of`), and a sale or an
edit there counts all of the holding's units. A household buy can be shared with children:
one entry per child plus the household's remainder, each with its share of the fees and the
cash, and a single move of the account's cash for the whole buy. A household unit edit can be
shared the same way: each child's own change, and the household's the rest of the account's,
so units move from the household to a child (or back) in one save, and no cash moves.

Cash moves only on a manual account kept as broker or exchange cash (`CASH_KINDS`, the cash
finpanel keeps itself) and only when a price is given: a wallet or any other manual account
holds the units, never the money they cost; a bank's account has the bank's own balance; and
a Kraken account's cash is Kraken's. None of those is touched here.

A Kraken account's units come from Kraken alone: its sync writes the difference to what it
reports (`record_exchange`, `source = "kraken"`), and every hand-written path into it (a buy,
a sale, a unit edit, deleting, restoring or undoing one of its entries, a broker import) is
refused (`FROM_KRAKEN`), so nothing is counted twice.
"""

from __future__ import annotations

import logging
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import ROUND_DOWN, Decimal
from typing import Any, Literal

from pydantic import ValidationError
from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from uuid6 import uuid7

from finpanel.core.audit import record as audit
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import fx, valuation
from finpanel.modules.investments.errors import Unprocessable
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from finpanel.modules.investments.schemas import (
    MAX_CASH,
    DeletedEntry,
    EntryIn,
)

log = logging.getLogger("finpanel.investments")

ZERO = Decimal(0)
# Manual accounts whose balance is cash at a broker or an exchange: the only ones a priced buy
# or sale moves the cash of.
CASH_KINDS = frozenset({"broker_cash", "exchange_cash"})
# An exchange account's units are its exchange's: written by its sync only.
FROM_KRAKEN = "Kraken's units come from Kraken"
TOO_MUCH = "That is more money than an account can hold"
ENTRY_NOT_FOUND = "Entry not found"
UNDOABLE = "This entry holds values its undo couldn't put back, so it isn't deleted"
ARCHIVED = "The account is archived: restore it to record entries"
# A crypto wallet (`banking.is_wallet`) holds coins only, and no cash (it isn't in CASH_KINDS).
WALLET_COINS_ONLY = "A crypto wallet holds coins only: record shares and funds in cash at a broker"
FUTURE = "The date is in the future: pick today or an earlier day"
NO_RATES = "Exchange rates aren't loaded yet: try again in a minute"
ECB_DOWN = "The European Central Bank isn't answering: try again in a few minutes"
NOT_QUOTED = (
    "There's no exchange rate for {currency}, so finpanel can't move the cash: leave the "
    "price empty, then update the cash by hand"
)
CHILDREN_OFF = "Turn children's savings on first, in Admin"
IN_NAME = "This account is in {name}'s name: everything in it is theirs"
NOT_ONE_SAVE = "These entries weren't recorded together"
MONEY = Decimal("0.0001")
# Units as stored (`Quantity`: 10 places).
UNITS = Decimal("1e-10")
# Where an on-demand ECB download gets a session of its own; None: no download.
Rates = async_sessionmaker[AsyncSession] | None
# finpanel keeps no household time zone, and days are UTC days: a person ahead of UTC is
# already on tomorrow's date for a few hours of each day.
FUTURE_SLACK = timedelta(days=1)


@dataclass(frozen=True)
class CashMove:
    account_id: uuid.UUID
    # Signed, in the account's currency: a buy is negative, a sale positive.
    amount: Decimal
    currency: str
    # The account's balance once moved.
    balance: Decimal


@dataclass(frozen=True)
class RecordResult:
    # One entry, or for a buy shared with children the household's remainder (when there is
    # one) and then each child's, in the order asked.
    entries: tuple[LedgerEntry, ...]
    # None when no cash moved: no price, or not a manual account. A move that needs a rate
    # nobody has is refused (`NO_RATES`), never saved without its cash.
    cash: CashMove | None


def plain(units: Decimal) -> str:
    """2.0000000000 as "2", 0.5000000000 as "0.5", never in exponent form."""
    return format(units.normalize(), "f")


@dataclass(frozen=True)
class _Account:
    """What the ledger needs to know of a banking account."""

    id: uuid.UUID
    kind: str
    currency: str
    archived: bool
    # The child who owns it; None: the household's.
    owner: uuid.UUID | None
    manual_kind: str | None = None

    @property
    def wallet(self) -> bool:
        """A crypto wallet: coins only, and never any cash."""
        return self.kind == "manual" and self.manual_kind == banking.CRYPTO_WALLET

    @property
    def moves_cash(self) -> bool:
        """Whether a priced buy or sale moves this account's cash: broker or exchange cash
        only. A wallet's balance never follows what its coins cost."""
        return self.kind == "manual" and self.manual_kind in CASH_KINDS


async def _account(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> _Account:
    """The account an entry goes into: this household's, open, and not an exchange's."""
    account = await banking.get_account(session, account_id, household_id)
    if account.kind == "exchange":
        raise Conflict(FROM_KRAKEN)
    if account.archived_at is not None:
        raise Conflict(ARCHIVED)
    return _Account(
        account.id,
        account.kind,
        account.currency,
        archived=False,
        owner=account.owner_child_id,
        manual_kind=account.manual_kind,
    )


def _refuse_in_wallet(account: _Account, instrument: Instrument) -> None:
    """A crypto wallet holds coins only: a share, a fund or anything else is refused."""
    if account.wallet and instrument.kind != "crypto":
        raise Conflict(WALLET_COINS_ONLY)


def _refuse_future(day: date) -> None:
    """A day after tomorrow (UTC, as prices' and snapshots' days are) is refused; tomorrow
    is someone's today somewhere ahead of UTC."""
    if day > valuation.today() + FUTURE_SLACK:
        raise Unprocessable(FUTURE)


async def _instrument(
    session: AsyncSession, household_id: uuid.UUID, instrument_id: uuid.UUID
) -> Instrument:
    instrument = await session.get(Instrument, instrument_id)
    if instrument is None or instrument.household_id != household_id:
        raise NotFound("Instrument not found")
    return instrument


async def _find_holding(
    session: AsyncSession, account_id: uuid.UUID, instrument_id: uuid.UUID
) -> Holding | None:
    """The account's hand-kept holding of the instrument, locked: two entries at once on one
    holding are checked against each other's units, not around them."""
    return (
        await session.execute(
            select(Holding)
            .where(
                Holding.account_id == account_id,
                Holding.instrument_id == instrument_id,
                Holding.exchange_asset.is_(None),
            )
            .with_for_update()
        )
    ).scalar_one_or_none()


async def _holding(
    session: AsyncSession,
    account_id: uuid.UUID,
    instrument_id: uuid.UUID,
    *,
    holding_id: uuid.UUID | None = None,
) -> Holding:
    """The holding, created on first use (under `holding_id` when one is given), and locked."""
    await session.execute(
        insert(Holding)
        .values(
            id=holding_id or uuid7(),
            account_id=account_id,
            instrument_id=instrument_id,
            source="manual",
        )
        .on_conflict_do_nothing()
    )
    holding = await _find_holding(session, account_id, instrument_id)
    if holding is None:
        raise NotFound(ENTRY_NOT_FOUND)
    return holding


def _owner_filter(owner_child_id: uuid.UUID | None, in_name_of: uuid.UUID | None) -> Any:
    """The owner's entries in a holding. In an account in a child's name (`in_name_of`), the
    account's: those with no owner of their own or that child's. Another child's old entries
    there (from before the account changed hands) count for nobody."""
    if in_name_of is not None:
        return or_(LedgerEntry.owner_child_id.is_(None), LedgerEntry.owner_child_id == in_name_of)
    if owner_child_id is None:
        return LedgerEntry.owner_child_id.is_(None)
    return LedgerEntry.owner_child_id == owner_child_id


async def units_held(
    session: AsyncSession,
    holding_id: uuid.UUID,
    owner_child_id: uuid.UUID | None,
    *,
    in_name_of: uuid.UUID | None = None,
) -> Decimal:
    """What the owner (None: the household) holds in this holding: the sum of its entries.
    In an account in a child's name (`in_name_of`), everything the account's entries hold."""
    total = (
        await session.execute(
            select(func.coalesce(func.sum(LedgerEntry.units), ZERO)).where(
                LedgerEntry.holding_id == holding_id, _owner_filter(owner_child_id, in_name_of)
            )
        )
    ).scalar_one()
    return Decimal(total)


@dataclass(frozen=True)
class _Whose:
    """A child whose units a refusal is about, named in its words. `child_id` is set for a
    child's part of a shared edit: the household's form puts the refusal on that child's row by
    it (the problem's `child_id`), never by reading the words. Without it (a child's own entry,
    on their page) "You hold N there" stays as it is: the form says it in its own words."""

    name: str
    child_id: uuid.UUID | None = None


def _refusal(message: str, whose: _Whose | None) -> Conflict:
    if whose is None or whose.child_id is None:
        return Conflict(message)
    return Conflict(message, extra={"child_id": str(whose.child_id)})


def _hold_none(whose: _Whose | None = None) -> Conflict:
    return _refusal(_holds(whose, ZERO), whose)


def _holds(whose: _Whose | None, units: Decimal) -> str:
    """ "You hold 2 there", or for a child's part of a shared edit "Mira holds 2 there"."""
    if whose is None or whose.child_id is None:
        return f"You hold {plain(units)} there"
    return f"{whose.name} holds {plain(units)} there"


@dataclass(frozen=True)
class _Running:
    """The owner's units in a holding as they run from one day on, before a change."""

    # At the end of the day the change falls on.
    on_day: Decimal
    # The least at the end of that day or any later one.
    least: Decimal
    # Today's total: what the entries add up to.
    total: Decimal


async def _running(
    session: AsyncSession,
    holding_id: uuid.UUID,
    owner_child_id: uuid.UUID | None,
    day: date,
    *,
    in_name_of: uuid.UUID | None = None,
) -> _Running:
    """Units held is a running total, not just today's: a sale dated before its buy would
    leave none (or less) on the days between. One ordered pass over the owner's entries."""
    rows = await session.execute(
        select(LedgerEntry.day, func.sum(LedgerEntry.units))
        .where(LedgerEntry.holding_id == holding_id, _owner_filter(owner_child_id, in_name_of))
        .group_by(LedgerEntry.day)
        .order_by(LedgerEntry.day)
    )
    on_day, later = ZERO, []
    for entry_day, units in rows.tuples():
        if entry_day <= day:
            on_day += units
        else:
            later.append(Decimal(units))
    running = least = on_day
    for units in later:
        running += units
        least = min(least, running)
    return _Running(on_day, least, running)


async def _refuse_below_zero(
    session: AsyncSession,
    holding_id: uuid.UUID,
    owner_child_id: uuid.UUID | None,
    day: date,
    units: Decimal,
    *,
    in_name_of: uuid.UUID | None = None,
    whose: _Whose | None = None,
    sale: bool = False,
) -> None:
    """Units can't go below none on any day: a sale or a negative edit dated `day` takes at
    most what is held then and still leaves later sales and edits what they took. `whose` names
    the child whose units they are: a dated refusal says whose ran short, never "You", and an
    edit's next step is its own (no buy to record for units that came by a move)."""
    if units >= 0:
        return
    held = await _running(session, holding_id, owner_child_id, day, in_name_of=in_name_of)
    if held.least + units >= 0:
        return
    if held.total + units < 0:
        raise _refusal(_holds(whose, held.total), whose)
    if held.on_day + units < 0:
        if whose is None:
            message = (
                f"You held {plain(held.on_day)} there on that date: pick a later date, or "
                "record the buy first"
            )
        else:
            step = (
                "pick a later date, or record the buy first"
                if sale
                else "take off less, or change the date"
            )
            message = f"{whose.name} held {plain(held.on_day)} there on that date: {step}"
        raise _refusal(message, whose)
    if whose is None:
        message = (
            "Later sales or edits need some of these units: on that date you can take at most "
            f"{plain(held.least)} there"
        )
    else:
        message = (
            f"Later sales or edits need some of {whose.name}'s units: on that date at most "
            f"{plain(held.least)} can be taken there"
        )
    raise _refusal(message, whose)


def _cash_or_none(cash: Decimal | None) -> Decimal | None:
    """A move that rounds to nothing is no move; one too large to store is refused."""
    if cash is None or cash == 0:
        return None
    if abs(cash) >= MAX_CASH:
        raise BadRequest(TOO_MUCH)
    return cash


async def _cash_amount(
    session: AsyncSession,
    account: _Account,
    instrument: Instrument,
    entry: EntryIn,
    rates: Rates,
) -> Decimal | None:
    """What the entry moves in the account's cash, or None when it moves none. With no rate
    for the day it is refused, never saved without the cash it promised: a currency the ECB
    doesn't quote says so; an ECB that didn't answer says so; otherwise the rates aren't loaded
    yet. When the stored rates stop before the day (none yet on a new install, or a scheduled
    fetch that stalled) the ECB is asked first (`fx.load_on_demand`, in its own session, never
    this one)."""
    if not account.moves_cash or entry.price is None or entry.type == "adjust":
        return None
    gross = entry.units * entry.price
    fees = entry.fees or ZERO
    amount = -(gross + fees) if entry.type == "buy" else gross - fees
    pair = (instrument.currency, account.currency)
    cash = await fx.convert(session, entry.day, amount, *pair)
    answered = True
    if cash is None:
        if rates is not None and await fx.behind(session, entry.day):
            answered = await load_rates(rates)
            cash = await fx.convert(session, entry.day, amount, *pair)
        empty, missing = await fx.missing_currencies(session, pair)
        if cash is None and not empty and missing:
            raise Conflict(NOT_QUOTED.format(currency=sorted(missing)[0]))
    if cash is None:
        raise Conflict(NO_RATES if answered else ECB_DOWN)
    return _cash_or_none(cash)


async def load_rates(rates: async_sessionmaker[AsyncSession]) -> bool:
    """Catch the exchange rates up now (`fx.load_on_demand`); a gap it fills queues the
    snapshots' recompute from its first day. False when the ECB didn't answer."""
    return await fx.load_on_demand(rates, today=valuation.today(), on_gap=valuation.queue_from)


async def _move_cash(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    amount: Decimal,
    reason: str,
) -> Decimal:
    """Move the account's cash; returns its balance after."""
    row = await banking.adjust_manual_balance(
        session, actor_id, account_id, household_id, amount, reason=reason
    )
    return row.amount


async def _audit(
    session: AsyncSession, action: str, actor_id: uuid.UUID, entry: LedgerEntry
) -> None:
    await audit(
        session,
        action,
        actor_user_id=actor_id,
        target_type="ledger_entry",
        target_id=str(entry.id),
        metadata={"type": entry.type, "holding_id": str(entry.holding_id)},
    )


async def _history_changed(session: AsyncSession, household_id: uuid.UUID, day: date) -> None:
    """The holdings' history changed from `day` on: a backdated change queues the snapshots'
    recompute from that day."""
    await valuation.queue_recompute(session, household_id, day)


async def _entry_in_household(
    session: AsyncSession, household_id: uuid.UUID, entry_id: uuid.UUID, *, lock: bool
) -> tuple[LedgerEntry, Holding, _Account]:
    """The entry, its holding and its account, if the entry is this household's. Another
    household's id gets the same answer as no such entry: it proves nothing."""
    row = await session.get(LedgerEntry, entry_id, with_for_update=lock)
    holding = await session.get(Holding, row.holding_id) if row is not None else None
    if row is None or holding is None:
        raise NotFound(ENTRY_NOT_FOUND)
    try:
        account = await banking.get_account(session, holding.account_id, household_id)
    except NotFound:
        raise NotFound(ENTRY_NOT_FOUND) from None
    return (
        row,
        holding,
        _Account(
            account.id,
            account.kind,
            account.currency,
            archived=account.archived_at is not None,
            owner=account.owner_child_id,
            manual_kind=account.manual_kind,
        ),
    )


@dataclass(frozen=True)
class _Plan:
    """What recording an entry would do. Everything a refusal depends on is read here, so
    the preview and the save cannot disagree."""

    account: _Account
    instrument: Instrument
    # Signed as stored: a sale is negative.
    units: Decimal
    # The account's holding of the instrument; None before a first buy.
    holding: Holding | None
    # What the owner holds of it before the entry.
    held: Decimal
    # In the account's currency, signed; None when no cash moves.
    cash: Decimal | None
    cash_before: Decimal | None
    cash_after: Decimal | None
    # Who gets which units, signed: (owner stored on the entry, units). One pair, or for an
    # entry shared with children the household's remainder (left out when nothing remains)
    # and each child's.
    shares: tuple[tuple[uuid.UUID | None, Decimal], ...]


async def _check_owners(
    session: AsyncSession,
    household_id: uuid.UUID,
    account: _Account,
    entry: EntryIn,
    children_on: bool,
) -> None:
    """A child's entry, or a buy shared with children, only while children's savings is on
    and only for the household's children. In an account in a child's name, only that
    child's entries: never another child's, the household's, or a shared buy."""
    if (entry.owner_child_id is not None or entry.children) and not children_on:
        raise Conflict(CHILDREN_OFF)
    if account.owner is not None:
        if entry.owner_child_id != account.owner:
            await refuse_in_name(session, household_id, account.owner)
        return
    for child_id in [entry.owner_child_id, *(c.child_id for c in entry.children)]:
        if child_id is not None:
            await household_service.get_child(session, household_id, child_id)


async def refuse_in_name(session: AsyncSession, household_id: uuid.UUID, owner: uuid.UUID) -> None:
    """Refuse what would split an account in a child's name: everything in it is theirs."""
    child = await household_service.get_child(session, household_id, owner)
    raise Conflict(IN_NAME.format(name=child.name))


def _shares(
    account: _Account, entry: EntryIn, units: Decimal
) -> tuple[tuple[uuid.UUID | None, Decimal], ...]:
    if account.owner is not None:
        # The account decides whose its entries are: stored with no owner of their own.
        return ((None, units),)
    if not entry.children:
        return ((entry.owner_child_id, units),)
    rest = units - sum(c.units for c in entry.children)
    children = tuple((c.child_id, c.units) for c in entry.children)
    # A buy's remainder is the household's when some is left; an edit's, when it changes.
    kept = rest != 0 if entry.type == "adjust" else rest > 0
    return (((None, rest),) if kept else ()) + children


def _shared_edit(account: _Account, entry: EntryIn) -> bool:
    """A unit edit in a household account that changes children's units too."""
    return entry.type == "adjust" and bool(entry.children) and account.owner is None


async def _refuse_shares_below_zero(
    session: AsyncSession,
    household_id: uuid.UUID,
    holding: Holding | None,
    day: date,
    shares: tuple[tuple[uuid.UUID | None, Decimal], ...],
) -> None:
    """A shared edit takes from each owner only what that owner holds, on every day from its
    date on; a refusal names the child it is about."""
    for owner, part in shares:
        if part >= 0:
            continue
        whose = (
            None
            if owner is None
            else _Whose(
                (await household_service.get_child(session, household_id, owner)).name, owner
            )
        )
        if holding is None:
            raise _hold_none(whose)
        await _refuse_below_zero(session, holding.id, owner, day, part, whose=whose)


async def _plan(
    session: AsyncSession,
    household_id: uuid.UUID,
    entry: EntryIn,
    rates: Rates = None,
    *,
    children_on: bool = False,
) -> _Plan:
    """Validate the entry and work out its effect, writing nothing. Every refusal is here."""
    _refuse_future(entry.day)
    account = await _account(session, household_id, entry.account_id)
    await _check_owners(session, household_id, account, entry, children_on)
    instrument = await _instrument(session, household_id, entry.instrument_id)
    _refuse_in_wallet(account, instrument)
    units = -entry.units if entry.type == "sell" else entry.units
    cash = await _cash_amount(session, account, instrument, entry, rates)
    holding = await _find_holding(session, account.id, instrument.id)
    shares = _shares(account, entry, units)
    shared_edit = _shared_edit(account, entry)
    if units < 0 and holding is None and not shared_edit:
        raise _hold_none()
    # What the view's owner holds: the household's (or the entry's child's) part.
    mine = entry.owner_child_id
    held = ZERO
    if holding is not None:
        held = await units_held(session, holding.id, mine, in_name_of=account.owner)
    if shared_edit:
        # Each owner's part on its own: the household's and every child's.
        await _refuse_shares_below_zero(session, household_id, holding, entry.day, shares)
    elif holding is not None and units < 0:
        # A sale or an edit takes units; a sale is never shared, nor a buy's units taken. A
        # child's (their own entry, or in their account) is refused in their name.
        child = mine or account.owner
        whose = (
            None
            if child is None
            else _Whose((await household_service.get_child(session, household_id, child)).name)
        )
        await _refuse_below_zero(
            session,
            holding.id,
            mine,
            entry.day,
            units,
            in_name_of=account.owner,
            whose=whose,
            sale=entry.type == "sell",
        )
    before = after = None
    if cash is not None:
        # The balance's own bound, so a balance too large to store refuses the entry.
        before = await banking.manual_balance(session, account.id)
        after = banking.manual_balance_after(before, cash)
    return _Plan(account, instrument, units, holding, held, cash, before, after, shares)


def _mine(plan: _Plan, entry: EntryIn) -> Decimal:
    """The units the entry gives its own owner (the household's remainder of a shared buy)."""
    if plan.account.owner is not None or not entry.children:
        return plan.units
    return sum((u for owner, u in plan.shares if owner is None), ZERO)


def _split(total: Decimal | None, parts: list[Decimal]) -> list[Decimal | None]:
    """`total` shared out by `parts`, to the cent's hundredth: every share but the first is
    rounded towards zero and the first takes what is left, so they add up to `total` exactly
    and none changes sign. A share of nothing is None. One part takes it all."""
    if total is None:
        return [None] * len(parts)
    whole = sum(parts, ZERO)
    rest = [(total * p / whole).quantize(MONEY, rounding=ROUND_DOWN) for p in parts[1:]]
    return [v if v != 0 else None for v in [total - sum(rest, ZERO), *rest]]


@dataclass(frozen=True)
class PreviewCash:
    account_id: uuid.UUID
    currency: str
    before: Decimal
    after: Decimal


@dataclass(frozen=True)
class Preview:
    units_after: Decimal
    cash: PreviewCash | None
    converted: bool
    # An entry shared with children: each child's units in the account once it is in.
    children_after: tuple[tuple[uuid.UUID, Decimal], ...] = ()


async def preview(
    session: AsyncSession,
    household_id: uuid.UUID,
    entry: EntryIn,
    *,
    rates: Rates = None,
    children_on: bool = False,
) -> Preview:
    """What `record` would do with this entry, refusing what it would refuse. Writes nothing
    (an on-demand rates download, with `rates`, is written and committed on its own). The
    cash is the whole buy's; the units after are the view owner's (the household's remainder
    of a buy shared with children)."""
    plan = await _plan(session, household_id, entry, rates, children_on=children_on)
    cash = None
    if plan.cash is not None and plan.cash_before is not None and plan.cash_after is not None:
        cash = PreviewCash(
            plan.account.id, plan.account.currency, plan.cash_before, plan.cash_after
        )
    children_after: list[tuple[uuid.UUID, Decimal]] = []
    if entry.children and plan.account.owner is None:
        for owner, part in plan.shares:
            if owner is None:
                continue
            had = (
                ZERO if plan.holding is None else await units_held(session, plan.holding.id, owner)
            )
            children_after.append((owner, had + part))
    return Preview(
        plan.held + _mine(plan, entry),
        cash,
        converted=cash is not None and plan.instrument.currency != plan.account.currency,
        children_after=tuple(children_after),
    )


async def record(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    entry: EntryIn,
    *,
    rates: Rates = None,
    children_on: bool = False,
) -> RecordResult:
    """Record an entry (a buy, a sale or a unit edit), finding or creating the holding, and
    move the broker cash a priced buy or sale moves. Every refusal comes before anything is
    written. `rates` lets a buy before the first rates download them (`_cash_amount`).
    `children_on` says children's savings is on: a child's entry or a shared one needs it.
    A buy shared with children writes one entry per owner, each with its share of the fees and
    the cash, and moves the cash once for the whole buy. A shared unit edit writes one entry
    per owner whose units change, and moves no cash."""
    plan = await _plan(session, household_id, entry, rates, children_on=children_on)
    account, instrument, cash = plan.account, plan.instrument, plan.cash
    holding = plan.holding or await _holding(session, account.id, instrument.id)
    move = None
    if cash is not None:
        # First, so a balance too large to store refuses the entry with it.
        balance = await _move_cash(
            session, actor_id, household_id, account.id, cash, f"investments.{entry.type}"
        )
        move = CashMove(account.id, cash, account.currency, balance)
    parts = [u for _, u in plan.shares]
    fees = _split(entry.fees, parts)
    cashes = _split(cash, parts)
    rows = []
    for (owner, part), part_fees, part_cash in zip(plan.shares, fees, cashes, strict=True):
        row = LedgerEntry(
            holding_id=holding.id,
            owner_child_id=owner,
            day=entry.day,
            type=entry.type,
            units=part,
            price=entry.price,
            # A share of fees that rounds to nothing is no fee, but a price keeps its fees
            # stated: zero rather than none.
            fees=None if entry.fees is None else (part_fees or ZERO),
            cash_amount=part_cash,
            cash_currency=account.currency if part_cash is not None else None,
            source="manual",
            note=(entry.note or "").strip() or None,
        )
        session.add(row)
        rows.append(row)
    await session.flush()
    for row in rows:
        await _audit(session, "investments.entry_recorded", actor_id, row)
    await session.flush()
    for row in rows:
        await session.refresh(row)
    await _history_changed(session, household_id, entry.day)
    return RecordResult(tuple(rows), move)


# Imports: a broker's statement, written in one go (Rulings 71, 72, 76)

NOT_BROKER = "An import goes into cash at a broker: pick a broker account, or a new one"
IMPORT_BELOW_ZERO = "{symbol} would go below zero units on {day}: check its lots"
TWO_LINES = "Two lines point at {symbol}: choose another for one"
GAP_OWNERS = (
    "{symbol}: the broker shows fewer units than the account holds, and finpanel can't tell "
    "whose to take: check who its lots are for"
)
# Rows per INSERT, well under the driver's bound on parameters.
IMPORT_CHUNK = 500
ImportSource = Literal["import_xtb", "import_degiro"]


@dataclass(frozen=True)
class ImportRow:
    """A lot as the broker recorded it, in the listing's currency."""

    external_id: str
    day: date
    type: Literal["buy", "sell", "adjust"]
    # Signed as stored: a sale is negative.
    units: Decimal
    price: Decimal | None
    fees: Decimal | None
    owner_child_id: uuid.UUID | None


@dataclass(frozen=True)
class ImportHolding:
    """One statement line on its instrument, with its lots."""

    instrument_id: uuid.UUID
    # How the refusal names it.
    symbol: str
    # What the broker says the account holds: the lots and what the account holds already
    # are reconciled to it.
    statement_units: Decimal
    rows: tuple[ImportRow, ...]
    # The days a gap is dated (Ruling 72): starting units, and a unit edit taking some.
    opening_day: date
    edit_day: date


@dataclass(frozen=True)
class ImportOutcome:
    holdings: int
    entries: int
    # Lots whose external id the holding already had: left as they were.
    already: int
    openings: int
    edits: int
    # The earliest day written; None when nothing was.
    first_day: date | None


def _day(day: date) -> str:
    """A day as people read it in a message: "3 Feb 2025"."""
    return f"{day.day} {day:%b %Y}"


def broker_account(account: _Account) -> None:
    """An import goes into cash at a broker only (Ruling 71)."""
    if account.kind != "manual" or account.manual_kind != "broker_cash":
        raise Conflict(NOT_BROKER)


async def import_account(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> _Account:
    """The account an import goes into: this household's, open, and cash at a broker."""
    account = await _account(session, household_id, account_id)
    broker_account(account)
    return account


async def _check_import_owners(
    session: AsyncSession,
    household_id: uuid.UUID,
    account: _Account,
    owners: set[uuid.UUID],
    children_on: bool,
) -> None:
    """A child's lot only while children's savings is on, for one of the household's children;
    in an account in a child's name only that child's (stored as the account's)."""
    if owners and not children_on:
        raise Conflict(CHILDREN_OFF)
    for owner in sorted(owners):
        if account.owner is not None and owner != account.owner:
            await refuse_in_name(session, household_id, account.owner)
        await household_service.get_child(session, household_id, owner)


async def _units_by_owner(
    session: AsyncSession, holding_id: uuid.UUID, up_to: date
) -> dict[uuid.UUID | None, Decimal]:
    """Each owner's units in a holding at the end of `up_to`, the statement's last day: what
    the broker's figure is for (Ruling 90). Entries after it are a newer statement's, or
    trades recorded since, so an older export re-imported takes nothing away."""
    rows = await session.execute(
        select(LedgerEntry.owner_child_id, func.sum(LedgerEntry.units))
        .where(LedgerEntry.holding_id == holding_id, LedgerEntry.day <= up_to)
        .group_by(LedgerEntry.owner_child_id)
    )
    return {owner: Decimal(units) for owner, units in rows.tuples()}


def _edit_owner(
    held: dict[uuid.UUID | None, Decimal], taken: Decimal, symbol: str
) -> uuid.UUID | None:
    """Whose units a negative gap takes, in a household account: the household's when it holds
    them, else the one child whose lots hold them all. Anyone else's is a guess: refused."""
    if held.get(None, ZERO) >= taken:
        return None
    able = [owner for owner, units in held.items() if owner is not None and units >= taken]
    if len(able) == 1:
        return able[0]
    raise Conflict(GAP_OWNERS.format(symbol=symbol))


def _hand_key(
    day: date, type: str, units: Decimal, owner: uuid.UUID | None
) -> tuple[date, str, Decimal, uuid.UUID | None]:
    return (day, type, units.quantize(UNITS), owner)


async def _by_hand(
    session: AsyncSession, holding_id: uuid.UUID, *, in_name: bool
) -> dict[tuple[date, str, Decimal, uuid.UUID | None], list[uuid.UUID]]:
    """The holding's entries recorded by hand with no broker id, by what an imported lot would
    have to match (Ruling 91): day, type, units and owner (in an account in a child's name,
    everything is the account's). Oldest first."""
    rows = await session.execute(
        select(
            LedgerEntry.id,
            LedgerEntry.day,
            LedgerEntry.type,
            LedgerEntry.units,
            LedgerEntry.owner_child_id,
        )
        .where(
            LedgerEntry.holding_id == holding_id,
            LedgerEntry.source == "manual",
            LedgerEntry.external_id.is_(None),
        )
        .order_by(LedgerEntry.created_at, LedgerEntry.id)
    )
    out: dict[tuple[date, str, Decimal, uuid.UUID | None], list[uuid.UUID]] = defaultdict(list)
    for entry_id, day, type_, units, owner in rows.tuples():
        out[_hand_key(day, type_, units, None if in_name else owner)].append(entry_id)
    return out


async def _first_day_below_zero(
    session: AsyncSession,
    holding_id: uuid.UUID,
    owner_child_id: uuid.UUID | None,
    *,
    in_name_of: uuid.UUID | None,
) -> date | None:
    """The first day the owner's units run below zero in the holding, if any. Not `_running`,
    which reads the units around one day before a change is written: an import checks after
    its rows are in, over every day, and its refusal names the day."""
    rows = await session.execute(
        select(LedgerEntry.day, func.sum(LedgerEntry.units))
        .where(LedgerEntry.holding_id == holding_id, _owner_filter(owner_child_id, in_name_of))
        .group_by(LedgerEntry.day)
        .order_by(LedgerEntry.day)
    )
    running = ZERO
    for day, units in rows.tuples():
        running += units
        if running < 0:
            return day
    return None


async def record_import(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    holdings: list[ImportHolding],
    *,
    source: ImportSource,
    children_on: bool = False,
) -> ImportOutcome:
    """Write a statement's lots into the account, one holding at a time under its lock. A lot
    whose external id the holding already has is left as it is and counted (`already`), so
    importing the same file again writes nothing. A new lot matching an entry recorded by hand
    with no broker id (same day, type, units and owner) adopts it: that entry takes the lot's
    external id, keeps its source, and nothing new is written (Ruling 91; each entry adopted
    once, counted as `already`). Then the gap between the broker's units and what the account
    held at the end of the statement's last day (`edit_day`, Ruling 90) is worked out under
    the same lock: above zero it is an `opening` (starting units), the household's (or the
    account's child's); below, a unit edit, the household's when it holds those units, else
    the one child's who does (`_edit_owner`). Entries move no cash: the statement's is set
    once by the caller. Any owner's units running below zero on any day refuses the whole
    import, naming the line: the caller's transaction is rolled back. One audit row for the
    import."""
    seen: set[uuid.UUID] = set()
    for held in holdings:
        if held.instrument_id in seen:
            # Ruling 79: one reconciliation over two lines would hide a mistake.
            raise Conflict(TWO_LINES.format(symbol=held.symbol))
        seen.add(held.instrument_id)
    account = await import_account(session, household_id, account_id)
    owners = {r.owner_child_id for h in holdings for r in h.rows if r.owner_child_id}
    await _check_import_owners(session, household_id, account, owners, children_on)
    for held in holdings:
        for row in held.rows:
            _refuse_future(row.day)
        _refuse_future(held.opening_day)
        _refuse_future(held.edit_day)
    entries = already = openings = edits = 0
    days: list[date] = []
    # One order for every import, so two at once lock their holdings without a deadlock.
    for held in sorted(holdings, key=lambda h: h.instrument_id):
        holding = await _holding(session, account.id, held.instrument_id)
        known = set(
            (
                await session.execute(
                    select(LedgerEntry.external_id).where(
                        LedgerEntry.holding_id == holding.id,
                        LedgerEntry.external_id.is_not(None),
                    )
                )
            ).scalars()
        )
        by_hand = await _by_hand(session, holding.id, in_name=account.owner is not None)
        values = []
        for row in held.rows:
            # The account decides whose its entries are (`_shares`).
            owner = None if account.owner is not None else row.owner_child_id
            hand = by_hand.get(_hand_key(row.day, row.type, row.units, owner))
            if row.external_id not in known and hand:
                await session.execute(
                    update(LedgerEntry)
                    .where(LedgerEntry.id == hand.pop(0))
                    .values(external_id=row.external_id)
                )
                known.add(row.external_id)
                already += 1
                continue
            values.append(
                {
                    "id": uuid7(),
                    "holding_id": holding.id,
                    "owner_child_id": owner,
                    "day": row.day,
                    "type": row.type,
                    "units": row.units,
                    "price": row.price,
                    "fees": row.fees,
                    "source": source,
                    "external_id": row.external_id,
                }
            )
        written: list[tuple[date, uuid.UUID | None]] = []
        for start in range(0, len(values), IMPORT_CHUNK):
            result = await session.execute(
                insert(LedgerEntry)
                .values(values[start : start + IMPORT_CHUNK])
                .on_conflict_do_nothing(constraint="ledger_entry_external_uq")
                .returning(LedgerEntry.day, LedgerEntry.owner_child_id)
            )
            written.extend(result.tuples())
        entries += len(written)
        already += len(values) - len(written)
        touched = {owner for _, owner in written}
        days.extend(day for day, _ in written)
        by_owner = await _units_by_owner(session, holding.id, held.edit_day)
        gap = held.statement_units - sum(by_owner.values(), ZERO)
        if gap != 0:
            opening = gap > 0
            day = held.opening_day if opening else held.edit_day
            gap_owner = (
                None
                if opening or account.owner is not None
                else _edit_owner(by_owner, -gap, held.symbol)
            )
            session.add(
                LedgerEntry(
                    holding_id=holding.id,
                    owner_child_id=gap_owner,
                    day=day,
                    type="opening" if opening else "adjust",
                    units=gap,
                    source=source,
                )
            )
            await session.flush()
            openings += opening
            edits += not opening
            touched.add(gap_owner)
            days.append(day)
        for owner in sorted(touched, key=lambda o: str(o or "")):
            below = await _first_day_below_zero(
                session, holding.id, owner, in_name_of=account.owner
            )
            if below is not None:
                raise Conflict(IMPORT_BELOW_ZERO.format(symbol=held.symbol, day=_day(below)))
    await audit(
        session,
        "investments.import_committed",
        actor_user_id=actor_id,
        target_type="account",
        target_id=str(account.id),
        metadata={
            "source": source,
            "holdings": len(holdings),
            "entries": entries,
            "already": already,
            "openings": openings,
            "edits": edits,
        },
    )
    first = min(days) if days else None
    if first is not None:
        await _history_changed(session, household_id, first)
    return ImportOutcome(len(holdings), entries, already, openings, edits, first)


# Kraken: the units its sync reports, written as the difference (Ruling 94)

NOT_EXCHANGE = "Only an exchange account's units come from its exchange"
# Units as stored are below this (`Quantity`: 18 digits before the point).
MAX_UNITS = Decimal("1e18")


@dataclass(frozen=True)
class ExchangeUnits:
    """What the exchange says the account holds of one instrument, under its asset (`BTC`)."""

    instrument_id: uuid.UUID
    asset: str
    units: Decimal


@dataclass(frozen=True)
class ExchangeOutcome:
    entries: int
    # Instruments the account held nothing of at the exchange before (a holding created).
    new_holdings: tuple[uuid.UUID, ...]
    # Instruments held after the sync (units above zero).
    held: int


async def _exchange_holding(
    session: AsyncSession, account_id: uuid.UUID, instrument_id: uuid.UUID, asset: str
) -> tuple[Holding, bool]:
    """The account's holding of the instrument at the exchange, created on first use, and
    locked; whether it was created now. One per instrument (Ruling 98): its staked and earn
    variants add to it."""
    found = (
        await session.execute(
            select(Holding)
            .where(
                Holding.account_id == account_id,
                Holding.instrument_id == instrument_id,
                Holding.source == "exchange",
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if found is not None:
        return found, False
    holding = Holding(
        account_id=account_id, instrument_id=instrument_id, source="exchange", exchange_asset=asset
    )
    session.add(holding)
    await session.flush()
    return holding, True


async def record_exchange(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    reported: list[ExchangeUnits],
) -> ExchangeOutcome:
    """Bring the exchange account's holdings to what the exchange reports, today: per holding,
    the difference between the exchange's units and the ledger's is ONE entry dated today,
    `source = "kraken"`, with no price and no cash (Ruling 94): an `opening` on a holding's
    first entry, an `adjust` after it, nothing when they agree. A holding the exchange no
    longer reports is taken to zero. Each holding under its lock, in one order, and through
    the running-total check; the snapshots' recompute is queued (`valuation.queue_recompute`).
    The entries are the account's (no owner of their own): a Kraken account in a child's name
    is that child's. The system writes them: one audit row when any is written. Flushes; the
    caller commits."""
    account = await banking.get_account(session, account_id, household_id)
    if account.kind != "exchange":
        raise Conflict(NOT_EXCHANGE)
    day = valuation.today()
    wanted: dict[uuid.UUID, ExchangeUnits] = {}
    for item in reported:
        if item.instrument_id in wanted:
            raise Conflict(TWO_LINES.format(symbol=item.asset))
        wanted[item.instrument_id] = item
    # What it held before and the exchange no longer reports: taken to nothing.
    before = (
        await session.execute(
            select(Holding.instrument_id, Holding.exchange_asset).where(
                Holding.account_id == account.id, Holding.source == "exchange"
            )
        )
    ).tuples()
    for instrument_id, asset in before:
        wanted.setdefault(instrument_id, ExchangeUnits(instrument_id, asset or "", ZERO))
    entries = held = 0
    created: list[uuid.UUID] = []
    # One order for every sync, so two at once lock their holdings without a deadlock.
    for instrument_id in sorted(wanted):
        item = wanted[instrument_id]
        target = item.units.quantize(UNITS)
        if target < 0 or target >= MAX_UNITS:
            # Never a negative holding or one too large to store: what was there stays.
            # Never what is held (the asset) in a log line: the instrument's id only.
            log.warning("exchange units out of range", extra={"instrument_id": str(instrument_id)})
            continue
        holding, new = await _exchange_holding(session, account.id, instrument_id, item.asset)
        if new and target == 0:
            await session.delete(holding)
            await session.flush()
            continue
        total, count = (
            await session.execute(
                select(func.coalesce(func.sum(LedgerEntry.units), ZERO), func.count()).where(
                    LedgerEntry.holding_id == holding.id
                )
            )
        ).one()
        gap = target - Decimal(total)
        held += target > 0
        if gap == 0:
            continue
        await _refuse_below_zero(
            session, holding.id, None, day, gap, in_name_of=account.owner_child_id
        )
        session.add(
            LedgerEntry(
                holding_id=holding.id,
                owner_child_id=None,
                day=day,
                type="opening" if count == 0 else "adjust",
                units=gap,
                source="kraken",
            )
        )
        await session.flush()
        entries += 1
        if new:
            created.append(instrument_id)
    if entries:
        await audit(
            session,
            "investments.exchange_synced",
            actor_user_id=None,
            target_type="account",
            target_id=str(account.id),
            metadata={"entries": entries, "holdings": held},
        )
        await _history_changed(session, household_id, day)
    return ExchangeOutcome(entries, tuple(created), held)


async def _deletable(
    session: AsyncSession,
    row: LedgerEntry,
    holding: Holding,
    account: _Account,
    owner: valuation.Owner,
) -> DeletedEntry:
    """Check the entry can go from `owner`'s view and what its undo would hold; writes nothing.
    The holding is locked."""
    if (
        not valuation.counts_in(account.owner, row.owner_child_id)
        or valuation.owner_of(account.owner, row.owner_child_id) != owner
    ):
        raise NotFound(ENTRY_NOT_FOUND)
    if holding.source == "exchange" or account.kind == "exchange":
        raise Conflict(FROM_KRAKEN)
    if account.archived:
        # Read-only, as for new entries: an archived account's undo would be refused anyway.
        raise Conflict(ARCHIVED)
    await session.execute(select(Holding.id).where(Holding.id == holding.id).with_for_update())
    if row.units > 0:
        # Taking a buy away takes its units from its day on: the sales and edits after it
        # must still find theirs.
        held = await _running(
            session, holding.id, row.owner_child_id, row.day, in_name_of=account.owner
        )
        if held.total - row.units < 0:
            raise Conflict(
                f"Later sales or edits took some of these units (you hold {plain(held.total)} "
                "there): delete those first, then this one"
            )
        if held.least - row.units < 0:
            raise Conflict(
                "Later sales or edits took some of these units: delete those first, then this one"
            )
    try:
        return DeletedEntry(
            id=row.id,
            holding_id=holding.id,
            account_id=account.id,
            instrument_id=holding.instrument_id,
            owner_child_id=row.owner_child_id,
            day=row.day,
            type=row.type,
            units=row.units,
            price=row.price,
            fees=row.fees,
            cash_amount=row.cash_amount,
            cash_currency=row.cash_currency,
            source=row.source,
            external_id=row.external_id,
            note=row.note,
        )
    except ValidationError:
        # Every rule the undo checks is one the ledger keeps when it writes, so this is a row
        # written some other way: refused (and logged), never a 500.
        log.warning(
            "entry not deletable: its undo would be refused", extra={"entry_id": str(row.id)}
        )
        raise Conflict(UNDOABLE) from None


async def _remove(session: AsyncSession, actor_id: uuid.UUID, row: LedgerEntry) -> None:
    await _audit(session, "investments.entry_deleted", actor_id, row)
    await session.delete(row)
    await session.flush()


async def delete_entry(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    entry_id: uuid.UUID,
    owner: valuation.Owner = None,
) -> DeletedEntry:
    """Delete an entry and reverse the cash it moved. The result puts it back (`restore_entry`).
    Only from its owner's view (`owner`, None for the household's): another's entry is not
    found there, as it isn't listed there."""
    row, holding, account = await _entry_in_household(session, household_id, entry_id, lock=True)
    deleted = await _deletable(session, row, holding, account, owner)
    # What the entry did move goes back, whatever kind the account is now: its cash followed.
    if deleted.cash_amount is not None and account.kind == "manual":
        await _move_cash(
            session,
            actor_id,
            household_id,
            account.id,
            -deleted.cash_amount,
            "investments.entry_deleted",
        )
    await _remove(session, actor_id, row)
    await _history_changed(session, household_id, deleted.day)
    return deleted


async def undo_save(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    entry_ids: list[uuid.UUID],
    owner: valuation.Owner = None,
) -> list[DeletedEntry]:
    """Take back a save (`record`): delete every entry it wrote and move their cash back once,
    for the whole buy (Ruling 54). The entries must be one save's: one holding, written in one
    transaction (the same `created_at`, the transaction's time), and every entry that holding
    has from that transaction: never part of a save. From the view the save was made in
    (`owner`): each entry is that owner's; from the household's view, in a household account,
    a child's too, for a buy shared with (or wholly for) children made on the household's page.
    That also lets the household's view take back a child's own save there: one household, one
    authority, and only whole. All or nothing, as `delete_entry` for each."""
    found = [
        await _entry_in_household(session, household_id, entry_id, lock=True)
        for entry_id in sorted(set(entry_ids))
    ]
    first, holding, account = found[0]
    if any(
        r.holding_id != first.holding_id or r.created_at != first.created_at for r, _, _ in found
    ):
        raise Conflict(NOT_ONE_SAVE)
    whole_save = set(
        (
            await session.execute(
                select(LedgerEntry.id).where(
                    LedgerEntry.holding_id == first.holding_id,
                    LedgerEntry.created_at == first.created_at,
                )
            )
        ).scalars()
    )
    if whole_save != set(entry_ids):
        raise Conflict(NOT_ONE_SAVE)
    deleted = []
    for row, _, _ in found:
        whose = valuation.owner_of(account.owner, row.owner_child_id)
        # A child's share of a household buy goes from the household's view too.
        view = whose if owner is None and account.owner is None else owner
        deleted.append(await _deletable(session, row, holding, account, view))
    moved = [d.cash_amount for d in deleted if d.cash_amount is not None]
    if moved and account.kind == "manual":
        await _move_cash(
            session,
            actor_id,
            household_id,
            account.id,
            -sum(moved, ZERO),
            "investments.save_undone",
        )
    for row, _, _ in found:
        await _remove(session, actor_id, row)
    await _history_changed(session, household_id, min(d.day for d in deleted))
    by_id = {d.id: d for d in deleted}
    return [by_id[i] for i in dict.fromkeys(entry_ids)]


async def restore_entry(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    deleted: DeletedEntry,
    owner: valuation.Owner = None,
    *,
    children_on: bool = False,
) -> LedgerEntry:
    """Put a deleted entry back under its own id, in the holding it was in, and move its cash
    again. The payload comes back from the client, so all of it is checked before anything is
    written: the account and instrument are this household's, the holding is theirs, and the
    entry would be the view's owner's (`owner`, as `delete_entry`). A child's own entry comes
    back only while children's savings is on (`children_on`): it would count on no page.

    Not always a round trip, on purpose: a wallet entry recorded before Ruling 36 stored a cash
    move its account should never have had. Its delete gives that cash back (`delete_entry`
    reverses what was stored); its undo stores none and takes none again, so the wallet ends
    where Ruling 36 puts it."""
    _refuse_future(deleted.day)
    account = await _account(session, household_id, deleted.account_id)
    if valuation.owner_of(account.owner, deleted.owner_child_id) != owner:
        raise NotFound(ENTRY_NOT_FOUND)
    if deleted.owner_child_id is not None:
        if not children_on:
            raise Conflict(CHILDREN_OFF)
        if account.owner is not None and deleted.owner_child_id != account.owner:
            # Never another child's entry inside a child's account.
            await refuse_in_name(session, household_id, account.owner)
        await household_service.get_child(session, household_id, deleted.owner_child_id)
    instrument = await _instrument(session, household_id, deleted.instrument_id)
    _refuse_in_wallet(account, instrument)
    if await session.get(LedgerEntry, deleted.id) is not None:
        await _entry_in_household(session, household_id, deleted.id, lock=False)
        raise Conflict("This entry is already there")
    # The cash goes back only where it came from, and only to cash a buy or sale moves (broker
    # or exchange cash, `CASH_KINDS`) in the same currency: anywhere else none is stored.
    cash = _cash_or_none(
        deleted.cash_amount
        if account.moves_cash and deleted.cash_currency == account.currency
        else None
    )
    existing = await session.get(Holding, deleted.holding_id, with_for_update=True)
    if existing is not None:
        if (
            existing.account_id != account.id
            or existing.instrument_id != instrument.id
            or existing.exchange_asset is not None
        ):
            raise NotFound(ENTRY_NOT_FOUND)
        holding = existing
    elif deleted.units < 0:
        raise _hold_none()
    else:
        holding = await _holding(session, account.id, instrument.id, holding_id=deleted.holding_id)
        if holding.id != deleted.holding_id:
            # The account already holds the instrument under another id: not where it was.
            raise NotFound(ENTRY_NOT_FOUND)
    await _refuse_below_zero(
        session,
        holding.id,
        deleted.owner_child_id,
        deleted.day,
        deleted.units,
        in_name_of=account.owner,
    )
    if cash is not None:
        await _move_cash(
            session, actor_id, household_id, account.id, cash, "investments.entry_restored"
        )
    row = LedgerEntry(
        id=deleted.id,
        holding_id=holding.id,
        owner_child_id=deleted.owner_child_id,
        day=deleted.day,
        type=deleted.type,
        units=deleted.units,
        price=deleted.price,
        fees=deleted.fees,
        cash_amount=cash,
        cash_currency=account.currency if cash is not None else None,
        source=deleted.source,
        external_id=deleted.external_id,
        note=deleted.note,
    )
    session.add(row)
    await session.flush()
    await _audit(session, "investments.entry_restored", actor_id, row)
    await session.flush()
    await session.refresh(row)
    await _history_changed(session, household_id, row.day)
    return row
