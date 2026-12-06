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
from finpanel.core.registry import tracker_facts
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import rules, service
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.matching import matches
from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.expenses.normalise import display_description, match_text, normalise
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
    transfer, no excluded entry, no recurring rule's and not on a tracker's own account (it
    takes no household category): closest to the bill's estimate first, then newest.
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
    own = (await tracker_facts.get(session, household_id)).account_tracker
    rows = [
        r
        for r in await tx.month_money_out(session, household_id, month)
        if r.classification in (None, "categorised")
        and r.rule_id not in others
        and r.account_id not in own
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
    # Locked as an undo locks it, so a second link of the same bill waits for the first.
    bill = await rules.planned_bill(session, household_id, bill_id, for_update=True)
    found = await tx.rows_by_ids(session, household_id, [body.transaction_id])
    if not found:
        raise NotFound("Transaction not found")
    entry = found[0]
    if entry.status != "booked" or entry.amount >= 0:
        raise Unprocessable("Only a booked payment can settle a bill")
    if not entry.date_known:
        raise Conflict(
            f"\u201c{display_description(entry.counterparty_name, entry.remittance_information)}"
            "\u201d has no date, so it can't pay a month's bill. "
            "Open it and give it a date with Edit transaction."
        )
    if entry.classification in ("transfer", "excluded"):
        raise Unprocessable("Only a payment that isn't a transfer or excluded can settle a bill")
    if not matches(
        normalise(body.pattern), match_text(entry.counterparty_name, entry.remittance_information)
    ):
        # Else the rule would let go of it at its next save.
        raise Unprocessable("The pattern doesn't match this payment")
    if body.rule_id is None and entry.rule_id is not None:
        # A rule sorted it: the bill goes into that rule, or not at all.
        sorter = await session.get(CategorisationRule, entry.rule_id)
        if sorter is not None and sorter.is_recurring:
            raise Conflict(f"Already the recurring bill {sorter.label or sorter.pattern}")
        raise Unprocessable("This payment is categorised by a rule: link it into that rule")
    await service.check_allowed(session, household_id, body.category_ids[0], [entry.account_id])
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
                # The bill's rule matches the text alone.
                amount=None,
                apply=body.apply,
                adopt_ids=body.adopt_ids,
            ),
            changed=changed,
        )
        # What the person entered stands until the first payment counts.
        target.planned_amount = bill.planned_amount
        target.planned_currency = bill.planned_currency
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


async def _locked(
    session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID
) -> CategorisationRule | None:
    """This household's rule with that id, locked so a second undo waits for the first."""
    rule = await session.get(CategorisationRule, rule_id, with_for_update=True)
    return rule if rule is not None and rule.household_id == household_id else None


async def unlink(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, body: BillLinkUndo
) -> None:
    """Undo a link (R5): the bill and, in a merge, the rule it went into, as they were, and
    the entries the link changed. What the bill's rule sorted since stays sorted, as the
    person's own choice, and no longer counts as the bill's."""
    bill, merged = body.bill, body.merged_into
    if not rules.is_hand_added(bill) or (
        merged is not None and (merged.pattern is None or merged.id == bill.id)
    ):
        raise Unprocessable("This is no link's undo")
    if merged is None:
        linked = await _locked(session, household_id, bill.id)
        if (
            linked is None
            or linked.pattern is None
            or not linked.is_recurring
            or linked.planned_amount is None
        ):
            # Never linked here, undone already, or a rule no bill went into.
            raise NotFound("Bill not found")
        target = linked
    else:
        found = await _locked(session, household_id, merged.id)
        if found is None or found.pattern is None:
            raise NotFound("Rule not found")
        target = found
        # The client carries the undo: it puts back only what a rule may hold.
        if not merged.is_recurring and merged.schedule.frequency != "monthly":
            raise Unprocessable("Only a recurring bill has a schedule")
        await rules._checked_schedule(
            session,
            merged.schedule,
            is_recurring=merged.is_recurring,
            action=target.action,
            category_ids=merged.category_ids,
        )
        assert merged.pattern is not None  # refused above
        merged = merged.model_copy(update={"pattern": rules._pattern(merged.pattern)})
        again = await session.get(CategorisationRule, bill.id)
        if again is not None:
            if again.household_id != household_id:
                raise NotFound("Bill not found")
            raise Conflict("The bill is back already")
    known = {
        c.id
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
    }
    wanted = {s.category_id for s in body.entries if s.category_id is not None}
    if not (wanted | set(merged.category_ids if merged else [])) <= known:
        raise NotFound("Category not found")

    # Nor does an undo put a category where the account's tracker refuses it, or leave an
    # entry without a date in no tracker (the triage undo's checks).
    await service.check_undo_fits(
        session, household_id, [tx.Snapshot(**s.model_dump()) for s in body.entries]
    )
    # The rules first: the entries' months are refreshed below by the shift each had.
    if merged is None:
        await rules.put_back(session, household_id, bill, target)
        # What it sorted after the link: kept as the person's choice, no longer the bill's.
        await tx.detach_rule(session, household_id, bill.id, release=True)
    else:
        await rules.put_back(session, household_id, merged, target)
        await rules.put_back(session, household_id, bill, None)
    if body.entries:
        await tx.restore(
            session,
            household_id,
            [tx.Snapshot(**s.model_dump()) for s in body.entries],
            valid_rule_ids=set(await rules.rule_map(session, household_id)),
        )
    await rules.refresh_rule_months(session, household_id, ids=[s.id for s in body.entries])
    if merged is not None:
        # What it sorted after the link follows its shift as it was.
        await rules.refresh_rule_months(session, household_id, rule_id=merged.id)
    await audit(
        session,
        "rule.bill_unlinked",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(bill.id),
        metadata={
            "rule_id": str(target.id),
            "merged": merged is not None,
            "entries": len(body.entries),
        },
    )
    await session.flush()
