"""A confirmed plan's checklist: lines ticked off from what the bank shows, or by hand."""

from __future__ import annotations

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import service as investments_service
from finpanel.modules.plan import accounts, months
from finpanel.modules.plan.models import MonthClose, MonthlyPlan, PlanTransfer

TOLERANCE = Decimal("5")


def _text_matches(row: tx.TxRow, needle: str) -> bool:
    """Case-insensitive, on the counterparty name, the remittance, or the counterparty IBAN."""
    n = needle.strip().casefold()
    if not n:
        return False
    if any(h and n in h.casefold() for h in (row.counterparty_name, row.remittance_information)):
        return True
    squeezed = "".join(n.split()).upper()
    iban = row.counterparty_iban
    return iban is not None and squeezed == "".join(iban.split()).upper()


def _open_to_plan(row: tx.TxRow) -> bool:
    return row.classification is None or (
        row.classification == "transfer" and row.transfer_peer_id is None
    )


async def _lines(session: AsyncSession, plan_id: uuid.UUID) -> list[PlanTransfer]:
    # populate_existing: a matched entry deleted by a bulk statement (an import replacing a
    # month) nulls transaction_id in the database only; a copy already in the session would
    # still claim it.
    return list(
        (
            await session.execute(
                select(PlanTransfer)
                .where(PlanTransfer.plan_id == plan_id)
                .order_by(PlanTransfer.created_at, PlanTransfer.id)
                .execution_options(populate_existing=True)
            )
        ).scalars()
    )


async def _taken(session: AsyncSession, household_id: uuid.UUID) -> set[uuid.UUID]:
    """Entries any line of any of the household's plans already holds."""
    held = (
        await session.execute(
            select(PlanTransfer.transaction_id)
            .join(MonthlyPlan, MonthlyPlan.id == PlanTransfer.plan_id)
            .where(
                MonthlyPlan.household_id == household_id,
                PlanTransfer.transaction_id.is_not(None),
            )
        )
    ).scalars()
    return {t for t in held if t is not None}


async def match_plan(
    session: AsyncSession, household_id: uuid.UUID, plan: MonthlyPlan, *, currency: str
) -> int:
    """Tick the lines still to do from entries booked since Confirm, up to the end of M+1.

    One entry ticks at most one line and a line takes at most one entry. Each entry goes to
    the line whose amount it is closest to (within €5); a tie between lines leaves it to
    nobody. Among entries claiming one line, the closest, then the earliest, wins.
    """
    if plan.confirmed_at is None:
        return 0
    lines = await _lines(session, plan.id)
    for line in lines:
        if line.state == "matched" and line.transaction_id is None:
            line.state, line.matched_at = "todo", None  # its entry was deleted
    todo = [line for line in lines if line.state == "todo"]
    if not todo:
        await session.flush()
        return 0
    listed = {
        r.account.id: r.account
        for r in await banking.list_accounts(session, household_id, include_archived=True)
    }
    rs = await accounts.roles(session, household_id)
    everyday = [a for a, r in rs.items() if r.role == "everyday"]
    taken = await _taken(session, household_id)
    rows = [
        r
        for r in await tx.outgoing_rows(
            session,
            household_id,
            everyday,
            plan.confirmed_at.astimezone(UTC).date(),
            months.last_day(months.add(plan.month, 1)),
            currency,
        )
        if r.id not in taken
    ]
    peers = {
        p.id: p
        for p in await tx.rows_by_ids(
            session, household_id, [r.transfer_peer_id for r in rows if r.transfer_peer_id]
        )
    }

    def fits(line: PlanTransfer, row: tx.TxRow) -> Decimal | None:
        if str(row.id) in line.ignored:
            return None
        diff = abs(-row.amount - line.amount)
        dest = listed.get(line.account_id)
        if diff > TOLERANCE or dest is None:
            return None
        if accounts.matched_by_money_leaving(dest.kind):
            r = rs.get(line.account_id)
            ok = (
                r is not None
                and r.match_text is not None
                and _open_to_plan(row)
                and _text_matches(row, r.match_text)
            )
        else:
            peer = peers.get(row.transfer_peer_id) if row.transfer_peer_id else None
            ok = peer is not None and peer.account_id == line.account_id
        return diff if ok else None

    claims: dict[uuid.UUID, list[tuple[Decimal, date, uuid.UUID]]] = defaultdict(list)
    for row in rows:
        fitting = sorted(
            ((d, line) for line in todo if (d := fits(line, row)) is not None),
            key=lambda x: x[0],
        )
        if not fitting or (len(fitting) > 1 and fitting[0][0] == fitting[1][0]):
            continue
        claims[fitting[0][1].id].append((fitting[0][0], row.effective_date, row.id))
    matched = 0
    now = datetime.now(UTC)
    for line in todo:
        for _, _, row_id in sorted(claims.get(line.id, [])):
            dest = listed[line.account_id]
            leaving = accounts.matched_by_money_leaving(dest.kind)
            if leaving and not await tx.mark_plan_transfer(session, household_id, row_id):
                continue
            line.state, line.transaction_id, line.matched_at = "matched", row_id, now
            matched += 1
            # Only cash finpanel keeps itself takes the money in: never a bank's or Kraken's.
            if (
                dest.kind == "manual"
                and line.balance_recorded_at is None
                and dest.archived_at is None
                and await investments_service.carries_broker_cash(session, dest.id, household_id)
            ):
                await _add_to_balance(session, None, line, dest.id, household_id)
            break
    await session.flush()
    return matched


async def _open_plans(
    session: AsyncSession, household_id: uuid.UUID, today: date
) -> list[MonthlyPlan]:
    """Every confirmed, unclosed plan whose window can still take entries, oldest first."""
    closed = exists().where(
        MonthClose.household_id == MonthlyPlan.household_id, MonthClose.month == MonthlyPlan.month
    )
    return list(
        (
            await session.execute(
                select(MonthlyPlan)
                .where(
                    MonthlyPlan.household_id == household_id,
                    MonthlyPlan.confirmed_at.is_not(None),
                    MonthlyPlan.month >= months.add(months.of(today), -2),
                    ~closed,
                )
                # Windows overlap: the older plan gets first pick of an entry both could take.
                .order_by(MonthlyPlan.month)
            )
        ).scalars()
    )


async def release_changed(
    session: AsyncSession,
    household_id: uuid.UUID,
    transaction_ids: Sequence[uuid.UUID],
    today: date,
) -> int:
    """Open plans' lines let go of entries whose text, amount or date just changed.

    The match rested on what the entry said before, so the line goes back to do and what the
    plan sorted is unsorted; `match_open_plans` then decides again. Only entries a sync or an
    edit just changed come here, never one merely re-read, so a person's untick (which frees
    the entry for good) or Clear is never undone. A balance already recorded stays recorded.
    """
    if not transaction_ids:
        return 0
    wanted = set(transaction_ids)
    released: list[uuid.UUID] = []
    for plan in await _open_plans(session, household_id, today):
        for line in await _lines(session, plan.id):
            if line.transaction_id in wanted:
                released.append(line.transaction_id)
                line.state, line.transaction_id, line.matched_at = "todo", None, None
    await session.flush()
    await tx.release_plan_transfers(session, household_id, released)
    return len(released)


async def match_open_plans(session: AsyncSession, household_id: uuid.UUID, today: date) -> int:
    """Every confirmed, unclosed plan whose window can still take entries (the sync hook)."""
    currency = (await household_service.require_household(session)).base_currency
    plans = await _open_plans(session, household_id, today)
    return sum([await match_plan(session, household_id, p, currency=currency) for p in plans])


async def _open_plan(session: AsyncSession, household_id: uuid.UUID, month: date) -> MonthlyPlan:
    plan = (
        await session.execute(
            select(MonthlyPlan).where(
                MonthlyPlan.household_id == household_id, MonthlyPlan.month == month
            )
        )
    ).scalar_one_or_none()
    if plan is None or plan.confirmed_at is None:
        raise Conflict("The plan isn't confirmed")
    closed = (
        await session.execute(
            select(MonthClose.id).where(
                MonthClose.household_id == household_id, MonthClose.month == month
            )
        )
    ).first()
    if closed is not None:
        raise Conflict("This month is closed")
    return plan


async def _line(session: AsyncSession, plan: MonthlyPlan, transfer_id: uuid.UUID) -> PlanTransfer:
    """The line, locked until the transaction ends and read fresh: a double submit waits for
    the first to commit, then sees what it wrote."""
    line = (
        await session.execute(
            select(PlanTransfer)
            .where(PlanTransfer.id == transfer_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if line is None or line.plan_id != plan.id:
        raise NotFound("Transfer not found")
    return line


async def set_state(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    transfer_id: uuid.UUID,
    state: str,
) -> None:
    """Tick by hand, skip, or put back to do. Unticking a matched line frees its entry for
    good: it is never offered to this line again, and its sorting is left as it is."""
    plan = await _open_plan(session, household_id, month)
    line = await _line(session, plan, transfer_id)
    if line.transaction_id is not None:
        line.ignored = [*line.ignored, str(line.transaction_id)]
    line.transaction_id, line.matched_at, line.state = None, None, state
    await session.flush()
    await audit(
        session,
        "plan.transfer_state",
        actor_user_id=actor_id,
        target_type="plan_transfer",
        target_id=str(line.id),
        metadata={"month": months.text(month), "state": state},
    )


async def _month_of(session: AsyncSession, line: PlanTransfer) -> date:
    return (
        await session.execute(select(MonthlyPlan.month).where(MonthlyPlan.id == line.plan_id))
    ).scalar_one()


async def _add_to_balance(
    session: AsyncSession,
    actor_id: uuid.UUID | None,
    line: PlanTransfer,
    account_id: uuid.UUID,
    household_id: uuid.UUID,
) -> None:
    """Add what a ticked line moved to its manual destination's balance, once. The system
    (no actor) does it for brokers and exchanges; a person does it with the button. Moved,
    not set: the account row is locked first (`banking.adjust_manual_balance`), so a buy
    paid from the same cash at the same moment adds up with it instead of being lost."""
    amount = line.amount
    if line.transaction_id is not None:
        (entry,) = await tx.rows_by_ids(session, household_id, [line.transaction_id])
        amount = -entry.amount
    await banking.adjust_manual_balance(
        session, actor_id, account_id, household_id, amount, reason="plan.balance_recorded"
    )
    line.balance_recorded_at = datetime.now(UTC)
    await session.flush()
    await audit(
        session,
        "plan.balance_recorded",
        actor_user_id=actor_id,
        target_type="plan_transfer",
        target_id=str(line.id),
        metadata={"month": months.text(await _month_of(session, line)), "amount": str(amount)},
    )


async def record_balance(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    transfer_id: uuid.UUID,
) -> None:
    """Add what was moved to a destination tracked by hand, once."""
    plan = await _open_plan(session, household_id, month)
    line = await _line(session, plan, transfer_id)
    account = await banking.get_account(session, line.account_id, household_id)
    if account.kind == "exchange":
        raise Conflict(banking.exchange_cash_refusal(account))
    if banking.is_wallet(account):
        raise Conflict(banking.WALLET_CASH)
    if account.kind != "manual":
        raise Conflict("A bank account's balance comes from the bank")
    if account.archived_at is not None:
        raise Conflict("The account is archived: restore it to update its balance")
    if line.state not in ("matched", "manual"):
        raise Conflict("Tick the transfer first")
    if line.balance_recorded_at is not None:
        raise Conflict("This transfer is already in the balance")
    await _add_to_balance(session, actor_id, line, account.id, household_id)
