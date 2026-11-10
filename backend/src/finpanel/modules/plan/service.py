"""A month's plan: assembled live until Confirm, frozen after; its lifecycle and edits."""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import service as banking
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import service as expenses
from finpanel.modules.expenses.normalise import display_description
from finpanel.modules.plan import accounts, closing, compute, matching, months
from finpanel.modules.plan.compute import ZERO
from finpanel.modules.plan.context import Ctx
from finpanel.modules.plan.errors import PreviousMonthOpen, Unprocessable
from finpanel.modules.plan.models import (
    MonthClose,
    MonthCloseBalance,
    MonthlyPlan,
    PlanLine,
    PlanTransfer,
)
from finpanel.modules.plan.schemas import (
    BalanceOut,
    BillLineOut,
    BreakdownOut,
    FrozenPlan,
    IncomeLineOut,
    LineIn,
    MatchedEntryOut,
    OneOffIn,
    OneOffOut,
    OneOffPatch,
    PlanCurrentOut,
    PlanOut,
    TransferOut,
)

__all__ = ["Ctx"]  # re-exported: callers may take Ctx from the service
HUNDRED = Decimal("100")


# --- rows -------------------------------------------------------------------------------


@dataclass(frozen=True)
class ClosedBalance:
    account_id: uuid.UUID
    amount: Decimal
    currency: str


async def closed_balances(
    session: AsyncSession, household_id: uuid.UUID
) -> dict[date, list[ClosedBalance]]:
    """Each closed month's frozen account balances, keyed by the month's first day.

    Every account's rows, children's included: callers filter.
    """
    rows = await session.execute(
        select(
            MonthClose.month,
            MonthCloseBalance.account_id,
            MonthCloseBalance.amount,
            MonthCloseBalance.currency,
        )
        .join(MonthCloseBalance, MonthCloseBalance.close_id == MonthClose.id)
        .where(MonthClose.household_id == household_id)
        .order_by(MonthClose.month, MonthCloseBalance.id)
    )
    out: dict[date, list[ClosedBalance]] = {}
    for month, account_id, amount, currency in rows.tuples():
        out.setdefault(month, []).append(ClosedBalance(account_id, amount, currency))
    return out


async def plan_row(
    session: AsyncSession, household_id: uuid.UUID, month: date
) -> MonthlyPlan | None:
    return (
        await session.execute(
            select(MonthlyPlan).where(
                MonthlyPlan.household_id == household_id, MonthlyPlan.month == month
            )
        )
    ).scalar_one_or_none()


async def _ensure_row(session: AsyncSession, household_id: uuid.UUID, month: date) -> MonthlyPlan:
    row = await plan_row(session, household_id, month)
    if row is None:
        row = MonthlyPlan(household_id=household_id, month=month)
        session.add(row)
        await session.flush()
    return row


async def _lines(session: AsyncSession, plan: MonthlyPlan | None) -> list[PlanLine]:
    if plan is None:
        return []
    return list(
        (
            await session.execute(
                select(PlanLine)
                .where(PlanLine.plan_id == plan.id)
                .order_by(PlanLine.created_at, PlanLine.id)
            )
        ).scalars()
    )


async def transfers_of(session: AsyncSession, plan_id: uuid.UUID) -> list[PlanTransfer]:
    return list(
        (
            await session.execute(
                select(PlanTransfer)
                .where(PlanTransfer.plan_id == plan_id)
                .order_by(PlanTransfer.created_at, PlanTransfer.id)
            )
        ).scalars()
    )


# --- the live plan ----------------------------------------------------------------------


@dataclass(frozen=True)
class _Live:
    frozen: FrozenPlan
    transfers: list[TransferOut]
    waiting: bool
    configured: bool
    shares_total: Decimal


def _income(e: expenses.Expectation, o: PlanLine | None) -> IncomeLineOut:
    overridden = o is not None and o.amount is not None
    assert e.category_id is not None  # an income comes from a rule with a category
    return IncomeLineOut(
        rule_id=e.rule_id,
        label=e.label,
        named=e.named,
        rule_amount=e.rule_amount,
        category_id=e.category_id,
        estimate=e.estimate,
        months=e.months,
        amount=o.amount if overridden and o else e.estimate,
        overridden=overridden,
        arrived=e.settled is not None,
        arrived_amount=e.settled,
        counted_as_estimate=e.settled is None,
    )


def _bill(e: expenses.Expectation, o: PlanLine | None) -> BillLineOut:
    overridden = o is not None and o.amount is not None
    return BillLineOut(
        rule_id=e.rule_id,
        label=e.label,
        named=e.named,
        rule_amount=e.rule_amount,
        schedule=e.schedule,
        planned=e.planned,
        basis=e.basis,
        category_id=e.category_id,
        estimate=e.estimate,
        months=e.months,
        amount=o.amount if overridden and o else e.estimate,
        overridden=overridden,
        included=o.included if o is not None else True,
        paid=e.settled is not None,
        paid_amount=e.settled,
    )


async def _live(
    session: AsyncSession,
    household_id: uuid.UUID,
    month: date,
    plan: MonthlyPlan | None,
    ctx: Ctx,
) -> _Live:
    listed = {r.account.id: r for r in await banking.list_accounts(session, household_id)}
    rs = await accounts.roles(session, household_id)
    taking_part = {
        a: r for a, r in rs.items() if a in listed and listed[a].account.currency == ctx.currency
    }

    def by_name(a: uuid.UUID) -> str:
        return listed[a].account.display_name.casefold()

    everyday = sorted((a for a, r in taking_part.items() if r.role == "everyday"), key=by_name)
    destinations = sorted(
        (a for a, r in taking_part.items() if r.role != "everyday"),
        key=lambda a: (taking_part[a].role != "savings", by_name(a)),
    )
    lines = await _lines(session, plan)
    overrides = {ln.rule_id: ln for ln in lines if ln.rule_id is not None}
    expected = [
        e for e in await expenses.recurring_expectations(session, household_id, month) if e.due
    ]
    incomes = [_income(e, overrides.get(e.rule_id)) for e in expected if e.kind == "income"]
    bills = [_bill(e, overrides.get(e.rule_id)) for e in expected if e.kind == "bill"]
    one_offs = [
        OneOffOut(
            id=ln.id, label=ln.label or "", amount=ln.amount or ZERO, category_id=ln.category_id
        )
        for ln in lines
        if ln.kind == "one_off"
    ]
    waiting = any(not i.arrived for i in incomes) and (
        plan is None or plan.started_anyway_at is None
    )
    balances = [
        BalanceOut(
            account_id=a,
            display_name=listed[a].account.display_name,
            balance=(bal.amount if (bal := listed[a].balance) is not None else None),
            buffer=taking_part[a].buffer or ZERO,
        )
        for a in everyday
    ]
    figures = compute.Figures(
        everyday_total=sum((b.balance or ZERO for b in balances), ZERO),
        bills_to_come=sum((b.amount for b in bills if b.included and not b.paid), ZERO),
        one_offs_total=sum((o.amount for o in one_offs), ZERO),
        buffers_total=sum((b.buffer for b in balances), ZERO),
        # Started anyway or not: an income on its way stays in the sum as an estimate.
        incomes_expected=sum((i.amount for i in incomes if i.counted_as_estimate), ZERO),
    )
    shares = [(a, taking_part[a].share or ZERO) for a in destinations]
    splits = compute.split(figures.available, shares, ctx.rounding)
    transfers = [
        TransferOut(
            id=None,
            account_id=s.account_id,
            display_name=listed[s.account_id].account.display_name,
            role=taking_part[s.account_id].role,
            kind=listed[s.account_id].account.kind,
            share=s.share,
            amount=s.amount,
            state="todo",
            matched=None,
            can_record_balance=False,
        )
        for s in splits
    ]
    breakdown = BreakdownOut(
        everyday_total=figures.everyday_total,
        bills_to_come=figures.bills_to_come,
        one_offs_total=figures.one_offs_total,
        buffers_total=figures.buffers_total,
        incomes_expected=figures.incomes_expected,
        available=figures.available,
        short=figures.short,
        remainder=compute.remainder(figures.available, ctx.rounding),
    )
    return _Live(
        frozen=FrozenPlan(
            incomes=incomes, bills=bills, one_offs=one_offs, balances=balances, breakdown=breakdown
        ),
        transfers=transfers,
        waiting=waiting,
        configured=bool(everyday),
        shares_total=sum((s for _, s in shares), ZERO),
    )


# --- the confirmed plan -----------------------------------------------------------------


def _entry(row: tx.TxRow | None) -> MatchedEntryOut | None:
    if row is None:
        return None
    return MatchedEntryOut(
        id=row.id,
        account_name=row.account_name,
        description=display_description(row.counterparty_name, row.remittance_information),
        amount=row.amount,
        effective_date=row.effective_date,
    )


async def _checklist(
    session: AsyncSession, household_id: uuid.UUID, plan: MonthlyPlan
) -> list[TransferOut]:
    ts = await transfers_of(session, plan.id)
    listed = {
        r.account.id: r
        for r in await banking.list_accounts(session, household_id, include_archived=True)
    }
    rs = await accounts.roles(session, household_id)
    entries = {
        r.id: r
        for r in await tx.rows_by_ids(
            session, household_id, [t.transaction_id for t in ts if t.transaction_id]
        )
    }
    out: list[TransferOut] = []
    for t in ts:
        account = listed[t.account_id].account
        r = rs.get(t.account_id)
        out.append(
            TransferOut(
                id=t.id,
                account_id=t.account_id,
                display_name=account.display_name,
                role=r.role if r is not None and r.role != "everyday" else None,
                kind=account.kind,
                share=t.share,
                amount=t.amount,
                state=t.state,
                matched=_entry(entries.get(t.transaction_id)) if t.transaction_id else None,
                can_record_balance=(
                    account.kind == "manual"
                    and not banking.is_wallet(account)
                    and account.archived_at is None
                    and t.state in ("matched", "manual")
                    and t.balance_recorded_at is None
                ),
            )
        )
    return out


async def _with_arrivals(
    session: AsyncSession, household_id: uuid.UUID, month: date, frozen: FrozenPlan
) -> FrozenPlan:
    """A frozen plan's incomes with today's arrivals: the amounts and how they were counted
    stay as confirmed, but an income that lands after Confirm shows as arrived."""
    settled = {
        e.rule_id: e.settled
        for e in await expenses.recurring_expectations(session, household_id, month)
        if e.kind == "income"
    }
    # A rule no longer recurring has no expectation: its line keeps what was frozen.
    incomes = [
        i.model_copy(
            update={"arrived": settled[i.rule_id] is not None, "arrived_amount": settled[i.rule_id]}
        )
        if i.rule_id in settled
        else i
        for i in frozen.incomes
    ]
    return frozen.model_copy(update={"incomes": incomes})


async def _with_current_names(
    session: AsyncSession, household_id: uuid.UUID, frozen: FrozenPlan
) -> FrozenPlan:
    """A frozen plan's balances under the accounts' names today: a name is not a figure, so a
    rename after Confirm shows. An account deleted since keeps the name it was frozen with."""
    names = await banking.account_names(session, household_id)
    balances = [
        b.model_copy(update={"display_name": names.get(b.account_id, b.display_name)})
        for b in frozen.balances
    ]
    return frozen.model_copy(update={"balances": balances})


# --- reading ----------------------------------------------------------------------------


def _plannable(month: date, ctx: Ctx) -> bool:
    now = months.of(ctx.today)
    return month in (now, months.add(now, 1))


async def previous_open(
    session: AsyncSession, household_id: uuid.UUID, month: date, today: date
) -> str | None:
    """Last month, when it has ended, isn't closed and had anything in it (a plan, or an
    entry). Planning next month during this one never names this one: it can't be closed
    before the first day of next month."""
    if today < month:
        return None
    prev = months.add(month, -1)
    if await closing.close_row(session, household_id, prev) is not None:
        return None
    if await plan_row(session, household_id, prev) is not None:
        return months.text(prev)
    if (await tx.count_views(session, household_id, prev))["all"] > 0:
        return months.text(prev)
    return None


async def get_plan(
    session: AsyncSession, household_id: uuid.UUID, month: date, ctx: Ctx
) -> PlanOut:
    plan = await plan_row(session, household_id, month)
    closed = await closing.close_row(session, household_id, month)
    if plan is not None and plan.confirmed_at is not None and plan.frozen is not None:
        frozen = await _with_arrivals(
            session, household_id, month, FrozenPlan.model_validate(plan.frozen)
        )
        frozen = await _with_current_names(session, household_id, frozen)
        if closed is None:
            await matching.match_plan(
                session, household_id, plan, currency=plan.currency or ctx.currency
            )
        transfers = await _checklist(session, household_id, plan)
        status = (
            "closed"
            if closed
            else "done"
            if all(t.state != "todo" for t in transfers)
            else "planned"
        )
        configured, shares_total = True, sum((t.share for t in transfers), ZERO)
        rounding, currency = plan.rounding_step or ctx.rounding, plan.currency or ctx.currency
        can_reopen = (
            closed is None
            and _plannable(month, ctx)
            and not any(t.state in ("matched", "manual") for t in transfers)
        )
    else:
        live = await _live(session, household_id, month, plan, ctx)
        frozen, transfers = live.frozen, live.transfers
        status = "closed" if closed else "waiting" if live.waiting else "ready"
        configured, shares_total = live.configured, live.shares_total
        rounding, currency, can_reopen = ctx.rounding, ctx.currency, False
    open_transfers = sum(1 for t in transfers if t.id is not None and t.state == "todo")
    return PlanOut(
        month=months.text(month),
        status=status,
        configured=configured,
        plannable=closed is None and _plannable(month, ctx),
        currency=currency,
        rounding_step=rounding,
        shares_total=shares_total,
        incomes=frozen.incomes,
        bills=frozen.bills,
        one_offs=frozen.one_offs,
        balances=frozen.balances,
        breakdown=frozen.breakdown,
        transfers=transfers,
        can_reopen=can_reopen,
        confirmed_at=plan.confirmed_at if plan is not None else None,
        previous_open=await previous_open(session, household_id, month, ctx.today),
        close=await closing.close_view(session, household_id, month, closed, open_transfers, ctx),
    )


async def current(session: AsyncSession, household_id: uuid.UUID, ctx: Ctx) -> PlanCurrentOut:
    view = await get_plan(session, household_id, months.of(ctx.today), ctx)
    confirmed = [t for t in view.transfers if t.id is not None]
    return PlanCurrentOut(
        month=view.month,
        configured=view.configured,
        status=view.status,
        available=view.breakdown.available,
        short=view.breakdown.short,
        transfers_done=sum(1 for t in confirmed if t.state != "todo"),
        transfers_total=len(confirmed),
        previous_open=view.previous_open,
    )


# --- the lifecycle ----------------------------------------------------------------------


async def _open_month(
    session: AsyncSession, household_id: uuid.UUID, month: date, ctx: Ctx
) -> None:
    if not _plannable(month, ctx):
        raise Conflict("Only this month and next can be planned")
    if await closing.close_row(session, household_id, month) is not None:
        raise Conflict("This month is closed")


async def _editable(
    session: AsyncSession, household_id: uuid.UUID, month: date, ctx: Ctx
) -> MonthlyPlan:
    await _open_month(session, household_id, month, ctx)
    plan = await _ensure_row(session, household_id, month)
    if plan.confirmed_at is not None:
        raise Conflict("The plan is confirmed: reopen it to change it")
    return plan


async def _audit(
    session: AsyncSession,
    actor_id: uuid.UUID,
    action: str,
    target_type: str,
    target_id: uuid.UUID,
    **metadata: object,
) -> None:
    await audit(
        session,
        action,
        actor_user_id=actor_id,
        target_type=target_type,
        target_id=str(target_id),
        metadata=metadata,
    )


async def start_anyway(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, month: date, ctx: Ctx
) -> None:
    plan = await _editable(session, household_id, month, ctx)
    if plan.started_anyway_at is None:
        plan.started_anyway_at = datetime.now(UTC)
        await session.flush()
        await _audit(
            session,
            actor_id,
            "plan.started_anyway",
            "monthly_plan",
            plan.id,
            month=months.text(month),
        )


async def confirm(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    ctx: Ctx,
    *,
    acknowledge_open_previous: bool,
) -> None:
    await _open_month(session, household_id, month, ctx)
    plan = await plan_row(session, household_id, month)
    if plan is not None and plan.confirmed_at is not None:
        raise Conflict("The plan is already confirmed")
    live = await _live(session, household_id, month, plan, ctx)
    if not live.configured:
        raise Conflict("Give at least one account the everyday role first")
    if live.waiting:
        raise Conflict("Still waiting for income: start anyway, or wait until it arrives")
    if live.shares_total != HUNDRED:
        raise Conflict("The savings and investing shares must add up to 100%")
    if not acknowledge_open_previous:
        prev = await previous_open(session, household_id, month, ctx.today)
        if prev is not None:
            raise PreviousMonthOpen(f"{prev} isn't closed yet")
    plan = plan or await _ensure_row(session, household_id, month)
    b = live.frozen.breakdown
    plan.confirmed_at = datetime.now(UTC)
    plan.frozen = live.frozen.model_dump(mode="json")
    plan.available, plan.everyday_total, plan.buffers_total = (
        b.available,
        b.everyday_total,
        b.buffers_total,
    )
    plan.rounding_step, plan.currency = ctx.rounding, ctx.currency
    kept = [t for t in live.transfers if t.amount != ZERO]  # no line for a 0 share
    for t in kept:
        session.add(
            PlanTransfer(
                plan_id=plan.id,
                account_id=t.account_id,
                share=t.share,
                amount=t.amount,
                state="todo",
                ignored=[],
            )
        )
    await session.flush()
    await _audit(
        session,
        actor_id,
        "plan.confirmed",
        "monthly_plan",
        plan.id,
        month=months.text(month),
        available=str(b.available),
        transfers=len(kept),
    )
    await matching.match_plan(session, household_id, plan, currency=ctx.currency)


async def reopen(
    session: AsyncSession, actor_id: uuid.UUID, household_id: uuid.UUID, month: date, ctx: Ctx
) -> None:
    await _open_month(session, household_id, month, ctx)
    plan = await plan_row(session, household_id, month)
    if plan is None or plan.confirmed_at is None:
        raise Conflict("The plan isn't confirmed")
    ts = await transfers_of(session, plan.id)
    if any(t.state in ("matched", "manual") for t in ts):
        raise Conflict("A transfer is already done, so the plan can't be reopened")
    for t in ts:
        await session.delete(t)
    plan.confirmed_at = plan.frozen = None
    plan.available = plan.everyday_total = plan.buffers_total = None
    plan.rounding_step = plan.currency = None
    await session.flush()
    await _audit(
        session, actor_id, "plan.reopened", "monthly_plan", plan.id, month=months.text(month)
    )


# --- overrides and one-offs -------------------------------------------------------------


async def set_line(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    rule_id: uuid.UUID,
    body: LineIn,
    ctx: Ctx,
) -> None:
    plan = await _editable(session, household_id, month, ctx)
    expected = await expenses.recurring_expectations(session, household_id, month)
    e = next((x for x in expected if x.rule_id == rule_id and x.due), None)
    if e is None:
        raise NotFound("No recurring income or bill comes from that rule")
    line = (
        await session.execute(
            select(PlanLine).where(PlanLine.plan_id == plan.id, PlanLine.rule_id == rule_id)
        )
    ).scalar_one_or_none()
    if body.amount is None and body.included:
        if line is not None:
            await session.delete(line)
    else:
        line = line or PlanLine(plan_id=plan.id, rule_id=rule_id, kind=e.kind)
        line.kind, line.amount, line.included = e.kind, body.amount, body.included
        session.add(line)
    await session.flush()
    await _audit(
        session,
        actor_id,
        "plan.line_set",
        "categorisation_rule",
        rule_id,
        month=months.text(month),
        amount=str(body.amount) if body.amount is not None else None,
        included=body.included,
    )


async def _check_category(session: AsyncSession, category_id: uuid.UUID | None) -> None:
    if category_id is None:
        return
    if category_id not in {c.id for c in await categories.list_categories(session)}:
        raise Unprocessable("Choose a category that exists and isn't archived")


async def _one_off(session: AsyncSession, plan: MonthlyPlan, line_id: uuid.UUID) -> PlanLine:
    line = await session.get(PlanLine, line_id)
    if line is None or line.plan_id != plan.id or line.kind != "one_off":
        raise NotFound("One-off amount not found")
    return line


async def add_one_off(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    body: OneOffIn,
    ctx: Ctx,
) -> None:
    plan = await _editable(session, household_id, month, ctx)
    await _check_category(session, body.category_id)
    line = PlanLine(
        plan_id=plan.id,
        kind="one_off",
        label=body.label,
        amount=body.amount,
        category_id=body.category_id,
        included=True,
    )
    session.add(line)
    await session.flush()
    await _audit(
        session,
        actor_id,
        "plan.one_off_added",
        "plan_line",
        line.id,
        month=months.text(month),
        amount=str(body.amount),
    )


async def update_one_off(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    line_id: uuid.UUID,
    body: OneOffPatch,
    ctx: Ctx,
) -> None:
    plan = await _editable(session, household_id, month, ctx)
    line = await _one_off(session, plan, line_id)
    if body.label is not None:
        line.label = body.label.strip() or line.label
    if body.amount is not None:
        line.amount = body.amount
    if body.clear_category:
        line.category_id = None
    elif body.category_id is not None:
        await _check_category(session, body.category_id)
        line.category_id = body.category_id
    await session.flush()
    await _audit(
        session,
        actor_id,
        "plan.one_off_changed",
        "plan_line",
        line.id,
        month=months.text(month),
        amount=str(line.amount),
    )


async def delete_one_off(
    session: AsyncSession,
    actor_id: uuid.UUID,
    household_id: uuid.UUID,
    month: date,
    line_id: uuid.UUID,
    ctx: Ctx,
) -> None:
    plan = await _editable(session, household_id, month, ctx)
    line = await _one_off(session, plan, line_id)
    await session.delete(line)
    await session.flush()
    await _audit(
        session, actor_id, "plan.one_off_removed", "plan_line", line_id, month=months.text(month)
    )
