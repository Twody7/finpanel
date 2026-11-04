"""Linking a bill added by hand to the payment that settles it: the bill becomes a rule.

Without a merge, the bill's own row takes the pattern. In a merge, the rule that already
sorted the payment takes the bill's name and schedule, and the bill's row goes (R4). Either
way the chosen payment is the rule's afterwards, whatever sorted it before (R6), and the
answer carries what an undo needs to put back (R5).
"""

from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import Conflict, NotFound
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.expenses import rules, service
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.matching import matches
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.expenses.normalise import match_text, normalise
from finpanel.modules.expenses.schemas import (
    UNDO_ENTRIES,
    BillLinkIn,
    BillLinkOut,
    BillLinkUndo,
    RulePatch,
    TransactionOut,
)

CANDIDATES = 20


async def _recurring_ids(session: AsyncSession, household_id: uuid.UUID) -> set[uuid.UUID]:
    return set(
        (
            await session.execute(
                select(CategorisationRule.id).where(
                    CategorisationRule.household_id == household_id,
                    CategorisationRule.is_recurring.is_(True),
                )
            )
        ).scalars()
    )


async def candidates(
    session: AsyncSession, household_id: uuid.UUID, bill_id: uuid.UUID, month: date
) -> list[TransactionOut]:
    """The payments `month` (a first day) may hold for the bill, likeliest first (R3).

    Booked money out counting in that month, in the accounts Expenses shows, that is no
    transfer, no excluded entry and no recurring rule's: closest to the bill's estimate
    first, then newest.
    """
    bill = await rules.planned_bill(session, household_id, bill_id)
    expected = next(
        (
            e.estimate
            for e in await service.recurring_expectations(session, household_id, month)
            if e.rule_id == bill.id
        ),
        bill.planned_amount or Decimal(0),
    )
    others = await _recurring_ids(session, household_id)
    rows = [
        r
        for r in await tx.month_money_out(session, household_id, month)
        if r.classification in (None, "categorised") and r.rule_id not in others
    ]
    # Newest first already: a stable sort keeps that order among equally close amounts.
    rows.sort(key=lambda r: abs(abs(r.amount) - expected))
    return await service._items(session, household_id, rows[:CANDIDATES], month)


async def _merge_target(
    session: AsyncSession,
    household_id: uuid.UUID,
    bill: CategorisationRule,
    entry: tx.TxRow,
    rule_id: uuid.UUID,
) -> CategorisationRule:
    """The rule that sorted the payment, which the bill goes into."""
    target = await session.get(CategorisationRule, rule_id)
    if (
        target is None
        or target.household_id != household_id
        or target.id == bill.id
        or target.pattern is None
        or entry.rule_id != target.id
    ):
        raise Unprocessable("Only the rule that sorted this payment can take the bill")
    if target.action != "categorise":
        raise Unprocessable("Only a rule that categorises can take the bill")
    if target.is_recurring:
        raise Conflict(f"Already the recurring bill {target.label or target.pattern}")
    return target


def _first_states(*batches: list[tx.Snapshot]) -> dict[uuid.UUID, tx.Snapshot]:
    """Each row's earliest state, given the batches in the order they were read."""
    out: dict[uuid.UUID, tx.Snapshot] = {}
    for batch in batches:
        for s in batch:
            out.setdefault(s.id, s)
    return out


async def link(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    bill_id: uuid.UUID,
    body: BillLinkIn,
) -> BillLinkOut:
    bill = await rules.planned_bill(session, household_id, bill_id)
    found = await tx.rows_by_ids(session, household_id, [body.transaction_id])
    if not found:
        raise NotFound("Transaction not found")
    entry = found[0]
    if entry.status != "booked" or entry.amount >= 0:
        raise Unprocessable("Only a booked payment can settle a bill")
    if entry.classification in ("transfer", "excluded"):
        raise Unprocessable("Only a payment that isn't a transfer or excluded can settle a bill")
    if not matches(
        normalise(body.pattern), match_text(entry.counterparty_name, entry.remittance_information)
    ):
        # Else the rule would let go of it at its next save.
        raise Unprocessable("The pattern doesn't match this payment")
    target = (
        await _merge_target(session, household_id, bill, entry, body.rule_id)
        if body.rule_id is not None
        else None
    )
    chosen = rules.before(entry)
    bill_before = await rules.rule_snapshot(session, bill)
    merged_before = await rules.rule_snapshot(session, target) if target else None

    # Every row this may write, read before it writes: those offered for adoption and, in a
    # merge, those the rule owns (a new month shift moves them). `apply` reports the rows it
    # re-sorts as it goes, and the chosen payment's write returns its own (and its peer's).
    offered = [rules.before(r) for r in await tx.rows_by_ids(session, household_id, body.adopt_ids)]
    owned = (
        [
            rules.before(r)
            for r in await tx.rule_owned_rows(session, household_id, rule_id=target.id)
        ]
        if target
        else []
    )
    changed: list[tx.Snapshot] = []
    if target is None:
        applied = await rules.give_bill_a_pattern(
            session, household_id, bill, body, changed=changed
        )
        rule_id = bill.id
    else:
        _, applied = await rules.update_rule(
            session,
            household_id,
            actor_id,
            target.id,
            RulePatch(
                pattern=body.pattern,
                category_ids=body.category_ids,
                is_recurring=True,
                # A disabled rule would leave the bill out of every plan.
                enabled=True,
                label=body.label if body.label is not None else bill.label,
                schedule=body.schedule,
                month_shift=body.month_shift,
                apply=body.apply,
                adopt_ids=body.adopt_ids,
            ),
            changed=changed,
        )
        await session.delete(bill)
        await session.flush()
        rule_id = target.id
    # The person picked this payment: it is the rule's, even over a manual choice (R6).
    written = await tx.set_outcome(
        session,
        household_id,
        [entry.id],
        classification="categorised",
        category_id=body.category_ids[0],
        source="rule",
        rule_id=rule_id,
    )
    await rules.refresh_rule_months(session, household_id, ids=[entry.id])

    first = _first_states([chosen], offered, owned, changed, written)
    now = {r.id: rules.before(r) for r in await tx.rows_by_ids(session, household_id, list(first))}
    entries = [s for i, s in first.items() if now.get(i) != s]
    await audit(
        session,
        "rule.bill_linked",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(bill_id),
        metadata={"rule_id": str(rule_id), "merged": target is not None, "entries": len(entries)},
    )
    await session.flush()
    saved = (await rules.rule_map(session, household_id))[rule_id]
    years = await rules.saved_years(session, household_id, rule_id, applied)
    return BillLinkOut(
        saved=rules.saved_out(saved, applied, years),
        undo=(
            BillLinkUndo(
                bill=bill_before,
                merged_into=merged_before,
                entries=[service.snapshot_out(s) for s in entries],
            )
            if len(entries) <= UNDO_ENTRIES
            else None
        ),
    )
