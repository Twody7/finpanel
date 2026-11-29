"""Entries a person adds by hand: on any account, decided like any other entry, and theirs to
change or delete (with undo), unlike what the bank sent."""

from __future__ import annotations

import uuid
from datetime import date, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.core.registry import tracker_facts
from finpanel.modules.banking import sync
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.expenses import imports, service
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.schemas import (
    DeletedEntry,
    ManualDeletedOut,
    ManualEditOut,
    ManualEntryIn,
    ManualEntryPatch,
    ManualFieldsOut,
    ManualRestoreIn,
    RestoreIn,
    TransactionOut,
)

# Today by the server's clock may still be yesterday for a person east of it.
ENTRY_DAYS_AHEAD = 1


async def _check_date(
    session: AsyncSession, household_id: uuid.UUID, day: date, *, today: date
) -> None:
    if day > today + timedelta(days=ENTRY_DAYS_AHEAD):
        raise Unprocessable("An entry can't be dated in the future")
    floor = await imports.first_unimported_month(session, household_id)
    if floor is not None and day < floor:
        raise Unprocessable(
            f"Months before {floor:%Y-%m} come from a spreadsheet import, "
            "so entries can't be added to them"
        )


async def _audit(
    session: AsyncSession, action: str, actor_id: uuid.UUID, entry_id: uuid.UUID
) -> None:
    # Ids only: never the description or the amount.
    await audit(
        session,
        action,
        actor_user_id=actor_id,
        target_type="bank_transaction",
        target_id=str(entry_id),
        metadata={},
    )


async def _check_category(
    session: AsyncSession, household_id: uuid.UUID, body: ManualEntryIn
) -> None:
    """The entry's category (and the tracker page's tracker) must fit its account."""
    facts = await tracker_facts.get(session, household_id)
    if body.tracker_id is not None:
        own = facts.account_tracker.get(body.account_id)
        if own is not None and own != body.tracker_id:
            raise Conflict("This account belongs to a tracker: use one of its categories")
        if own is None and (
            body.category_id is None
            or facts.category_tracker.get(body.category_id) != body.tracker_id
        ):
            raise Conflict("Choose one of the tracker's categories")
    if body.category_id is not None:
        await service.usable_category(session, body.category_id)
        if not facts.allows(body.category_id, body.account_id):
            raise Conflict("This account belongs to a tracker: use one of its categories")


async def add(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    body: ManualEntryIn,
    *,
    today: date,
) -> TransactionOut:
    await _check_date(session, household_id, body.effective_date, today=today)
    await _check_category(session, household_id, body)
    fields = tx.ManualFields(body.effective_date, body.amount, body.description)
    entry_id = await tx.create_manual(session, household_id, body.account_id, fields)
    if body.category_id is not None:
        await tx.set_outcome(
            session,
            household_id,
            [entry_id],
            classification="categorised",
            category_id=body.category_id,
        )
    else:
        # Paired, ruled and plan-matched exactly as a synced entry would be.
        await sync.run_hooks(session, household_id, body.account_id, [entry_id])
    await _audit(session, "transaction.added", actor_id, entry_id)
    await session.flush()
    return await service.transaction_out(session, household_id, entry_id)


async def edit(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    transaction_id: uuid.UUID,
    body: ManualEntryPatch,
    *,
    today: date,
) -> ManualEditOut:
    rows = await tx.rows_by_ids(session, household_id, [transaction_id])
    if not rows:
        raise NotFound("Transaction not found")
    row = rows[0]
    if row.source != "manual":
        raise tx.NotManual()
    fields = tx.ManualFields(
        body.effective_date if body.effective_date is not None else row.effective_date,
        body.amount if body.amount is not None else row.amount,
        body.description if body.description is not None else (row.counterparty_name or ""),
    )
    if fields.effective_date != row.effective_date:
        await _check_date(session, household_id, fields.effective_date, today=today)
    before, snaps = await tx.update_manual(session, household_id, transaction_id, fields)
    if before != fields:
        # Whatever the edit left undecided is decided again, as a sync would. An edit that
        # changes nothing re-decides nothing, or it would undo a person's Clear or Unpair.
        await sync.run_hooks(session, household_id, row.account_id, [transaction_id])
    await _audit(session, "transaction.edited", actor_id, transaction_id)
    await session.flush()
    return ManualEditOut(
        entry=await service.transaction_out(session, household_id, transaction_id),
        before=ManualFieldsOut(
            effective_date=before.effective_date,
            amount=before.amount,
            description=before.description,
        ),
        previous=[service.snapshot_out(s) for s in snaps],
    )


async def delete(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, transaction_id: uuid.UUID
) -> ManualDeletedOut:
    record, snaps = await tx.delete_manual(session, household_id, transaction_id)
    await _audit(session, "transaction.deleted", actor_id, transaction_id)
    await session.flush()
    return ManualDeletedOut(
        entry=DeletedEntry(
            id=record.id,
            account_id=record.account_id,
            effective_date=record.fields.effective_date,
            amount=record.fields.amount,
            description=record.fields.description,
        ),
        previous=[service.snapshot_out(s) for s in snaps],
    )


async def undelete(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    body: ManualRestoreIn,
    *,
    today: date,
) -> TransactionOut:
    entry = body.entry
    await _check_date(session, household_id, entry.effective_date, today=today)
    fields = tx.ManualFields(entry.effective_date, entry.amount, entry.description)
    await tx.create_manual(session, household_id, entry.account_id, fields, entry_id=entry.id)
    if body.previous:
        await service.restore(session, household_id, RestoreIn(previous=body.previous))
    await _audit(session, "transaction.restored", actor_id, entry.id)
    await session.flush()
    return await service.transaction_out(session, household_id, entry.id)
