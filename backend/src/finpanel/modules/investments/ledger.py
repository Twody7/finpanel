"""The ledger: buys, sales and unit edits recorded by hand, and the broker cash they move.

A holding's units are the sum of its entries. Cash moves only on a manual account (broker cash
finpanel keeps itself) and only when a price is given: a bank's account has the bank's own
balance, and Kraken's units come from Kraken, so neither is touched here.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from uuid6 import uuid7

from finpanel.core.audit import record as audit
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.investments import fx
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from finpanel.modules.investments.schemas import DeletedEntry, EntryIn

ZERO = Decimal(0)
FROM_KRAKEN = "Kraken's units come from Kraken"
# Cash is stored as Numeric(18, 4).
MAX_CASH = Decimal("1e14")


@dataclass(frozen=True)
class CashMove:
    account_id: uuid.UUID
    # Signed, in the account's currency: a buy is negative, a sale positive.
    amount: Decimal
    currency: str


@dataclass(frozen=True)
class RecordResult:
    # One entry today; phase 2 splits an entry across children.
    entries: list[LedgerEntry]
    # None when no cash moved: no price, not a manual account, or no rate that day.
    cash: CashMove | None


def _plain(units: Decimal) -> str:
    """2.0000000000 as "2", 0.5000000000 as "0.5", never in exponent form."""
    return format(units.normalize(), "f")


@dataclass(frozen=True)
class _Account:
    """What the ledger needs to know of a banking account."""

    id: uuid.UUID
    kind: str
    currency: str


async def _account(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> _Account:
    account = await banking.get_account(session, account_id, household_id)
    if account.kind == "exchange":
        raise Conflict(FROM_KRAKEN)
    return _Account(account.id, account.kind, account.currency)


async def _instrument(
    session: AsyncSession, household_id: uuid.UUID, instrument_id: uuid.UUID
) -> Instrument:
    instrument = await session.get(Instrument, instrument_id)
    if instrument is None or instrument.household_id != household_id:
        raise NotFound("Instrument not found")
    return instrument


async def _holding(
    session: AsyncSession, account_id: uuid.UUID, instrument_id: uuid.UUID
) -> Holding:
    """The account's holding of the instrument, created on first use, and locked: two entries
    at once on one holding are checked against each other's units, not around them."""
    await session.execute(
        insert(Holding)
        .values(id=uuid7(), account_id=account_id, instrument_id=instrument_id, source="manual")
        .on_conflict_do_nothing(constraint="holding_account_instrument_uq")
    )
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
    ).scalar_one()


async def units_held(
    session: AsyncSession, holding_id: uuid.UUID, owner_child_id: uuid.UUID | None
) -> Decimal:
    """What the owner (None: the household) holds in this holding: the sum of its entries."""
    owner = (
        LedgerEntry.owner_child_id.is_(None)
        if owner_child_id is None
        else LedgerEntry.owner_child_id == owner_child_id
    )
    total = (
        await session.execute(
            select(func.coalesce(func.sum(LedgerEntry.units), ZERO)).where(
                LedgerEntry.holding_id == holding_id, owner
            )
        )
    ).scalar_one()
    return Decimal(total)


async def _refuse_below_zero(
    session: AsyncSession, holding_id: uuid.UUID, owner_child_id: uuid.UUID | None, units: Decimal
) -> None:
    """Units can't go below none: a sale or a negative edit takes at most what is held."""
    if units >= 0:
        return
    held = await units_held(session, holding_id, owner_child_id)
    if held + units < 0:
        raise Conflict(f"You hold {_plain(held)} there")


async def _cash_amount(
    session: AsyncSession,
    account: _Account,
    instrument: Instrument,
    entry: EntryIn,
) -> Decimal | None:
    """What the entry moves in the account's cash, or None when it moves none."""
    if account.kind != "manual" or entry.price is None or entry.type == "adjust":
        return None
    gross = entry.units * entry.price
    fees = entry.fees or ZERO
    amount = -(gross + fees) if entry.type == "buy" else gross - fees
    cash = await fx.convert(session, entry.day, amount, instrument.currency, account.currency)
    if cash is not None and abs(cash) >= MAX_CASH:
        raise BadRequest("That is more money than an account can hold")
    return cash


async def _move_cash(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    amount: Decimal,
    reason: str,
) -> None:
    await banking.adjust_manual_balance(
        session, actor_id, account_id, household_id, amount, reason=reason
    )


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
    """The holdings' history changed from `day` on. Valuation (Task 6) recomputes the snapshots
    of a backdated change from here; until it registers its job there is nothing to do."""


async def record(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, entry: EntryIn
) -> RecordResult:
    """Record a buy, a sale or a unit edit, finding or creating the holding, and move the
    broker cash a priced buy or sale moves."""
    account = await _account(session, household_id, entry.account_id)
    instrument = await _instrument(session, household_id, entry.instrument_id)
    holding = await _holding(session, account.id, instrument.id)
    units = -entry.units if entry.type == "sell" else entry.units
    await _refuse_below_zero(session, holding.id, entry.owner_child_id, units)
    cash = await _cash_amount(session, account, instrument, entry)
    row = LedgerEntry(
        holding_id=holding.id,
        owner_child_id=entry.owner_child_id,
        day=entry.day,
        type=entry.type,
        units=units,
        price=entry.price,
        fees=entry.fees,
        cash_amount=cash,
        cash_currency=account.currency if cash is not None else None,
        source="manual",
        note=(entry.note or "").strip() or None,
    )
    session.add(row)
    await session.flush()
    move = None
    if cash is not None:
        await _move_cash(
            session, actor_id, household_id, account.id, cash, f"investments.{entry.type}"
        )
        move = CashMove(account.id, cash, account.currency)
    await _audit(session, "investments.entry_recorded", actor_id, row)
    await session.flush()
    await session.refresh(row)
    await _history_changed(session, household_id, row.day)
    return RecordResult([row], move)


async def delete_entry(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, entry_id: uuid.UUID
) -> DeletedEntry:
    """Delete an entry and reverse the cash it moved. The result puts it back (`restore_entry`)."""
    row = await session.get(LedgerEntry, entry_id, with_for_update=True)
    holding = await session.get(Holding, row.holding_id) if row is not None else None
    if row is None or holding is None:
        raise NotFound("Entry not found")
    try:
        account = await banking.get_account(session, holding.account_id, household_id)
    except NotFound:
        # The same answer as for no such entry: an id from another household proves nothing.
        raise NotFound("Entry not found") from None
    if holding.source == "exchange" or account.kind == "exchange":
        raise Conflict(FROM_KRAKEN)
    await session.execute(select(Holding.id).where(Holding.id == holding.id).with_for_update())
    if row.units > 0:
        held = await units_held(session, holding.id, row.owner_child_id)
        if held - row.units < 0:
            raise Conflict(
                f"Later sales or edits took some of these units: you hold {_plain(held)} there"
            )
    deleted = DeletedEntry(
        id=row.id,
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
    await _audit(session, "investments.entry_deleted", actor_id, row)
    await session.delete(row)
    await session.flush()
    if deleted.cash_amount is not None and account.kind == "manual":
        await _move_cash(
            session,
            actor_id,
            household_id,
            account.id,
            -deleted.cash_amount,
            "investments.entry_deleted",
        )
    await _history_changed(session, household_id, deleted.day)
    return deleted


async def restore_entry(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, deleted: DeletedEntry
) -> LedgerEntry:
    """Put a deleted entry back under its own id and move its cash again."""
    account = await _account(session, household_id, deleted.account_id)
    instrument = await _instrument(session, household_id, deleted.instrument_id)
    holding = await _holding(session, account.id, instrument.id)
    if await session.get(LedgerEntry, deleted.id) is not None:
        raise Conflict("This entry is already there")
    await _refuse_below_zero(session, holding.id, deleted.owner_child_id, deleted.units)
    # The cash goes back only where it came from: a manual account in the same currency.
    cash = (
        deleted.cash_amount
        if account.kind == "manual" and deleted.cash_currency == account.currency
        else None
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
    if cash is not None:
        await _move_cash(
            session, actor_id, household_id, account.id, cash, "investments.entry_restored"
        )
    await _audit(session, "investments.entry_restored", actor_id, row)
    await session.flush()
    await session.refresh(row)
    await _history_changed(session, household_id, row.day)
    return row
