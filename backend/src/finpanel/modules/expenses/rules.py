"""Categorisation rules: storing them, applying them to entries, and previewing them."""

from __future__ import annotations

import calendar
import uuid
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.core.registry import TrackerFacts, tracker_facts
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import schedule
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.matching import RuleSpec, amount_fits, best_match, matches
from finpanel.modules.expenses.models import CategorisationRule, CategorisationRuleOption
from finpanel.modules.expenses.normalise import display_description, match_text, normalise
from finpanel.modules.expenses.schemas import (
    BillLinkIn,
    MonthShift,
    PlannedBillIn,
    PlannedBillOut,
    PlannedBillPatch,
    PreviewRowOut,
    RuleAmount,
    RuleIn,
    RuleOut,
    RuleOverlapOut,
    RulePatch,
    RulePreviewIn,
    RulePreviewOut,
    RuleSavedOut,
    RuleSavedYear,
    RuleSnapshot,
    Schedule,
    _check_options,
)
from finpanel.modules.household import service as household_service


def month_bounds(month: str) -> tuple[date, date]:
    year, mon = (int(p) for p in month.split("-"))
    return date(year, mon, 1), date(year, mon, calendar.monthrange(year, mon)[1])


async def _options(
    session: AsyncSession, rule_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, list[uuid.UUID]]:
    out: dict[uuid.UUID, list[uuid.UUID]] = {rid: [] for rid in rule_ids}
    if not rule_ids:
        return out
    rows = (
        await session.execute(
            select(CategorisationRuleOption)
            .where(CategorisationRuleOption.rule_id.in_(list(rule_ids)))
            .order_by(CategorisationRuleOption.rule_id, CategorisationRuleOption.position)
        )
    ).scalars()
    for o in rows:
        out[o.rule_id].append(o.category_id)
    return out


async def _archived_ids(session: AsyncSession) -> set[uuid.UUID]:
    return {
        c.id
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
        if c.archived_at
    }


async def _rules(session: AsyncSession, household_id: uuid.UUID) -> list[CategorisationRule]:
    return list(
        (
            await session.execute(
                select(CategorisationRule)
                .where(CategorisationRule.household_id == household_id)
                # A bill added by hand has no pattern: it matches nothing and is no rule here.
                .where(CategorisationRule.pattern.is_not(None))
                .order_by(CategorisationRule.pattern)
            )
        ).scalars()
    )


def _pat(r: CategorisationRule) -> str:
    assert r.pattern is not None  # `_rules` leaves pattern-less bills out
    return r.pattern


def _amount(r: CategorisationRule) -> RuleAmount | None:
    if r.amount is None or r.amount_currency is None:
        return None
    return RuleAmount(value=r.amount, currency=r.amount_currency)


def _out(
    r: CategorisationRule,
    options: list[uuid.UUID],
    archived: set[uuid.UUID],
    usage: dict[uuid.UUID, tuple[int, date]],
    year: int,
) -> RuleOut:
    count, last = usage.get(r.id, (0, None))
    assert r.pattern is not None  # `_rules` leaves pattern-less bills out
    return RuleOut(
        id=r.id,
        pattern=r.pattern,
        action=r.action,
        category_ids=options,
        is_recurring=r.is_recurring,
        enabled=r.enabled,
        paused=any(c in archived for c in options),
        matched_this_year=count,
        matched_year=year,
        last_match=last,
        created_at=r.created_at,
        month_shift=MonthShift(
            months_earlier=r.months_earlier, next_month_from_day=r.next_month_from_day
        ),
        amount=_amount(r),
        label=r.label,
        schedule=schedule.of(r),
    )


async def rule_map(
    session: AsyncSession, household_id: uuid.UUID, *, today: date | None = None
) -> dict[uuid.UUID, RuleOut]:
    day = today or date.today()
    rs = await _rules(session, household_id)
    opts = await _options(session, [r.id for r in rs])
    archived = await _archived_ids(session)
    usage = await tx.rule_usage(session, household_id, day.year)
    return {r.id: _out(r, opts[r.id], archived, usage, day.year) for r in rs}


async def list_rules(
    session: AsyncSession, household_id: uuid.UUID, *, today: date
) -> list[RuleOut]:
    # By pattern; on one pattern, the text-only rule first, then by amount.
    return sorted(
        (await rule_map(session, household_id, today=today)).values(),
        key=lambda r: (r.pattern, r.amount is not None, r.amount.value if r.amount else Decimal(0)),
    )


async def load_specs(session: AsyncSession, household_id: uuid.UUID) -> list[RuleSpec]:
    rs = [r for r in await _rules(session, household_id) if r.enabled]
    opts = await _options(session, [r.id for r in rs])
    archived = await _archived_ids(session)
    return [
        RuleSpec(
            r.id,
            _pat(r),
            r.action,
            tuple(opts[r.id]),
            r.created_at,
            r.months_earlier,
            r.next_month_from_day,
            amount=r.amount,
            amount_currency=r.amount_currency,
            label=r.label,
        )
        for r in rs
        if not any(c in archived for c in opts[r.id])
    ]


@dataclass(frozen=True)
class RecurringRule:
    id: uuid.UUID
    # As people know it: its label, else its pattern.
    name: str
    # True when `name` is the label a person gave it.
    named: bool
    # None only for a bill added by hand (`planned`): it has no category until it is linked.
    category_id: uuid.UUID | None
    amount: RuleAmount | None
    schedule: Schedule
    planned_amount: Decimal | None
    # True for a bill added by hand: no pattern, so nothing has been seen to pay it yet.
    planned: bool


async def _recurring_rows(
    session: AsyncSession, household_id: uuid.UUID
) -> list[CategorisationRule]:
    """Enabled recurring rules, with or without a pattern."""
    return list(
        (
            await session.execute(
                select(CategorisationRule)
                .where(CategorisationRule.household_id == household_id)
                .where(CategorisationRule.enabled.is_(True))
                .where(CategorisationRule.is_recurring.is_(True))
                .where(CategorisationRule.action == "categorise")
                .order_by(CategorisationRule.pattern, CategorisationRule.created_at)
            )
        ).scalars()
    )


async def recurring_rules(session: AsyncSession, household_id: uuid.UUID) -> list[RecurringRule]:
    """What a month expects: enabled recurring rules sorting into one live category, and the
    bills added by hand.

    A shortlist decides nothing, and a transfer or exclude rule moves no income or spending.
    """
    rs = await _recurring_rows(session, household_id)
    opts = await _options(session, [r.id for r in rs])
    archived = await _archived_ids(session)
    out: list[RecurringRule] = []
    for r in rs:
        if r.pattern is None:
            out.append(
                RecurringRule(
                    r.id, r.label or "", True, None, None, schedule.of(r), r.planned_amount, True
                )
            )
        elif len(opts[r.id]) == 1 and opts[r.id][0] not in archived:
            out.append(
                RecurringRule(
                    r.id,
                    r.label or _pat(r),
                    r.label is not None,
                    opts[r.id][0],
                    _amount(r),
                    schedule.of(r),
                    r.planned_amount,
                    False,
                )
            )
    return out


def _bill_out(r: CategorisationRule) -> PlannedBillOut:
    assert r.label is not None and r.planned_amount is not None and r.planned_currency
    return PlannedBillOut(
        id=r.id,
        label=r.label,
        amount=r.planned_amount.quantize(Decimal("0.01")),
        currency=r.planned_currency,
        schedule=schedule.of(r),
    )


async def _unlinked(session: AsyncSession, household_id: uuid.UUID) -> list[CategorisationRule]:
    return list(
        (
            await session.execute(
                select(CategorisationRule)
                .where(CategorisationRule.household_id == household_id)
                .where(CategorisationRule.pattern.is_(None))
                .order_by(CategorisationRule.label, CategorisationRule.created_at)
            )
        ).scalars()
    )


async def planned_bills(session: AsyncSession, household_id: uuid.UUID) -> list[PlannedBillOut]:
    """The bills added by hand and not yet linked to a payment, by label."""
    return [_bill_out(r) for r in await _unlinked(session, household_id)]


async def create_planned_bill(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, body: PlannedBillIn
) -> PlannedBillOut:
    currency = (await household_service.require_household(session)).base_currency
    rule = CategorisationRule(
        household_id=household_id,
        pattern=None,
        action="categorise",
        is_recurring=True,
        enabled=True,
        label=body.label,
        planned_amount=body.amount,
        planned_currency=currency,
        frequency=body.schedule.frequency,
        due_month=body.schedule.due_month,
        months=body.schedule.months,
    )
    session.add(rule)
    await session.flush()
    await audit(
        session,
        "rule.bill_created",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(rule.id),
        metadata={},
    )
    await session.flush()
    return _bill_out(rule)


async def planned_bill(
    session: AsyncSession,
    household_id: uuid.UUID,
    bill_id: uuid.UUID,
    *,
    for_update: bool = False,
) -> CategorisationRule:
    """A bill added by hand and not linked yet, or 404; locked with `for_update`."""
    rule = await session.get(CategorisationRule, bill_id, with_for_update=for_update)
    if rule is None or rule.household_id != household_id or rule.pattern is not None:
        raise NotFound("Bill not found")
    return rule


async def rule_snapshot(session: AsyncSession, rule: CategorisationRule) -> RuleSnapshot:
    """A rule's fields and options as they stand, for an undo to put back."""
    return RuleSnapshot(
        id=rule.id,
        pattern=rule.pattern,
        label=rule.label,
        is_recurring=rule.is_recurring,
        enabled=rule.enabled,
        schedule=schedule.of(rule),
        category_ids=(await _options(session, [rule.id]))[rule.id],
        month_shift=MonthShift(
            months_earlier=rule.months_earlier, next_month_from_day=rule.next_month_from_day
        ),
        amount=_amount(rule),
        planned_amount=rule.planned_amount,
        planned_currency=rule.planned_currency,
    )


def is_hand_added(snap: RuleSnapshot) -> bool:
    """Whether a snapshot holds a bill added by hand, as the table's check wants one (R1)."""
    return (
        snap.pattern is None
        and snap.label is not None
        and bool(snap.label.strip())
        and snap.planned_amount is not None
        and snap.planned_amount > 0
        and snap.planned_currency is not None
        and snap.is_recurring
        and snap.amount is None
        and not snap.category_ids
    )


async def put_back(
    session: AsyncSession,
    household_id: uuid.UUID,
    snap: RuleSnapshot,
    rule: CategorisationRule | None,
) -> None:
    """A rule as an undo snapshot holds it: `rule`'s fields and options written back, or,
    with no `rule`, a bill a merge deleted inserted again under its own id."""
    new = rule is None
    if rule is None:
        rule = CategorisationRule(id=snap.id, household_id=household_id, action="categorise")
    async with _unique_guard(session):
        if new:
            session.add(rule)
        rule.pattern = snap.pattern
        rule.label = snap.label
        rule.is_recurring = snap.is_recurring
        rule.enabled = snap.enabled
        schedule.put(rule, snap.schedule)
        rule.months_earlier = snap.month_shift.months_earlier
        rule.next_month_from_day = snap.month_shift.next_month_from_day
        rule.amount = snap.amount.value if snap.amount else None
        rule.amount_currency = snap.amount.currency if snap.amount else None
        rule.planned_amount = snap.planned_amount
        rule.planned_currency = snap.planned_currency
    await _replace_options(session, rule.id, snap.category_ids)


async def update_planned_bill(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    bill_id: uuid.UUID,
    body: PlannedBillPatch,
) -> PlannedBillOut:
    rule = await planned_bill(session, household_id, bill_id)
    if body.label is not None:
        rule.label = body.label
    if body.amount is not None:
        rule.planned_amount = body.amount
    if body.schedule is not None:
        schedule.put(rule, body.schedule)
    await audit(
        session,
        "rule.bill_updated",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(rule.id),
        metadata={},
    )
    await session.flush()
    return _bill_out(rule)


def _fits(spec: RuleSpec, row: tx.TxRow, facts: TrackerFacts) -> bool:
    """A rule applies to an entry only where every category it offers may sit on the entry's
    account; a transfer or exclude rule always applies."""
    if spec.action != "categorise":
        return True
    return all(facts.allows(c, row.account_id) for c in spec.options)


def _win(row: tx.TxRow, specs: Sequence[RuleSpec], facts: TrackerFacts) -> RuleSpec | None:
    """The rule that decides this entry, by its text and its signed amount."""
    return best_match(
        match_text(row.counterparty_name, row.remittance_information),
        [s for s in specs if _fits(s, row, facts)] if not facts.empty else specs,
        amount=row.amount,
        currency=row.currency,
    )


def _desired(row: tx.TxRow, specs: Sequence[RuleSpec], facts: TrackerFacts) -> tx.RuleState:
    win = _win(row, specs, facts)
    if win is None:
        return tx.RuleState(row.id, None, None, None, None)
    if win.action == "categorise" and len(win.options) > 1:
        # A person's pick among its own suggestions stands; a row the rule sorted alone,
        # before it had several options, goes back to them.
        if (
            row.classification == "categorised"
            and row.rule_id == win.id
            and row.suggested_rule_id == win.id
            and row.category_id in win.options
        ):
            return _current(row)
        return tx.RuleState(row.id, None, None, None, win.id)
    if win.action == "categorise":
        return tx.RuleState(row.id, "categorised", win.options[0], win.id, None)
    classification: tx.Classification = "transfer" if win.action == "transfer" else "excluded"
    return tx.RuleState(row.id, classification, None, win.id, None)


def _current(row: tx.TxRow) -> tx.RuleState:
    return tx.RuleState(
        row.id,
        row.classification,  # type: ignore[arg-type]
        row.category_id,
        row.rule_id,
        row.suggested_rule_id,
    )


def before(row: tx.TxRow) -> tx.Snapshot:
    """A row's triage state as read, for an undo to put back."""
    return tx.Snapshot(
        row.id,
        row.classification,
        row.category_id,
        row.triage_source,
        row.rule_id,
        row.suggested_rule_id,
        row.transfer_peer_id,
        row.counts_in_month,
        row.counts_in_source,
    )


def rule_month(months_earlier: int, next_month_from_day: int | None, booked: date) -> date | None:
    """The month a rule's shift puts an entry booked on `booked` in, or None for its own."""
    index = booked.year * 12 + booked.month - 1
    if months_earlier:
        index -= months_earlier
    elif next_month_from_day is not None and booked.day >= next_month_from_day:
        index += 1
    else:
        return None
    return date(index // 12, index % 12 + 1, 1)


async def _shifts(
    session: AsyncSession, household_id: uuid.UUID
) -> dict[uuid.UUID, tuple[int, int | None]]:
    # Every rule, disabled ones too: a disabled rule still owns what it sorted.
    return {
        r.id: (r.months_earlier, r.next_month_from_day) for r in await _rules(session, household_id)
    }


async def refresh_rule_months(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    rule_id: uuid.UUID | None = None,
    ids: Sequence[uuid.UUID] | None = None,
) -> None:
    """Give every row a rule sorted the month its rule's shift says; a person's month stays."""
    shifts = await _shifts(session, household_id)
    changes: list[tuple[uuid.UUID, date | None]] = []
    for row in await tx.rule_owned_rows(session, household_id, rule_id=rule_id, ids=ids):
        if row.counts_in_source == "manual" or row.rule_id not in shifts:
            continue
        want = rule_month(*shifts[row.rule_id], row.effective_date)
        if want != row.counts_in_month:
            changes.append((row.id, want))
    await tx.write_rule_months(session, household_id, changes)


class AppliedIds(list[uuid.UUID]):
    """The rows a save sorted or adopted (all of them, for the list), and which were adopted."""

    def __init__(self, sorted_ids: Sequence[uuid.UUID], adopted: Sequence[uuid.UUID]) -> None:
        super().__init__([*sorted_ids, *adopted])
        self.adopted = list(adopted)

    @property
    def newly_sorted(self) -> int:
        return len(self) - len(self.adopted)


async def saved_years(
    session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID, applied: AppliedIds
) -> list[RuleSavedYear]:
    """What a save sorted and took over, by the year of the rule list that shows it, with
    that list's own total (`listed`): on an edit it also holds what earlier saves sorted."""
    adopted = set(applied.adopted)
    years = await tx.rule_years(session, household_id, rule_id, applied)
    return [
        RuleSavedYear(
            year=year,
            applied=sum(1 for i in ids if i not in adopted),
            adopted=sum(1 for i in ids if i in adopted),
            listed=await tx.rule_year_listed(session, household_id, rule_id, year),
        )
        for year, ids in sorted(years.items(), reverse=True)
    ]


def _outcome(spec: RuleSpec) -> tuple[tx.Classification, uuid.UUID | None] | None:
    """What a rule decides alone, or None when it decides nothing (several categories)."""
    if spec.action == "categorise":
        return ("categorised", spec.options[0]) if len(spec.options) == 1 else None
    return ("transfer" if spec.action == "transfer" else "excluded", None)


def _agrees(row: tx.TxRow, spec: RuleSpec, specs: Sequence[RuleSpec], facts: TrackerFacts) -> bool:
    """A hand-sorted entry the rule would sort the same way, and whose month its shift moves."""
    outcome = _outcome(spec)
    if outcome is None or row.status != "booked" or row.triage_source != "manual":
        return False
    if row.transfer_peer_id is not None or row.counts_in_source == "manual":
        return False
    if (row.classification, row.category_id) != (outcome[0], outcome[1]):
        return False
    win = _win(row, specs, facts)
    if win is None or win.id != spec.id:
        return False
    return rule_month(spec.months_earlier, spec.next_month_from_day, row.effective_date) is not None


async def apply_rules(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    ids: Sequence[uuid.UUID] | None = None,
    rule_id: uuid.UUID | None = None,
    changed: list[tx.Snapshot] | None = None,
) -> list[uuid.UUID]:
    """Decide every candidate row again and write only what changed.

    Returns the rows now sorted by a rule that were not before (by `rule_id` itself when it is
    given, so rows another rule sorted are not reported): their count is the "applied to N
    other entries" figure the Remember dialog reports, and the ids let the list show them
    sorted in place.

    A saved rule with an amount also takes entries of that exact amount another rule sorted,
    when it now wins them.

    `changed`, when given, receives each row's state before this writes it (for an undo).
    """
    specs = await load_specs(session, household_id)
    facts = await tracker_facts.get(session, household_id)
    saved = next((s for s in specs if s.id == rule_id), None) if rule_id is not None else None
    # A rule with an amount is more specific than any text alone: saving it takes the entries
    # of that exact amount another rule had sorted, when it now wins them.
    take = (
        (saved.amount, saved.amount_currency)
        if saved is not None and saved.amount is not None and saved.amount_currency is not None
        else None
    )
    rows = await tx.rule_candidates(
        session, household_id, ids=ids, include_rule_id=rule_id, take_amount=take
    )
    changes: list[tx.RuleState] = []
    newly_sorted: list[uuid.UUID] = []
    for row in rows:
        want = _desired(row, specs, facts)
        if want == _current(row):
            continue
        if not row.date_known and (
            facts.tracker_of(
                row.account_id, want.category_id if want.classification == "categorised" else None
            )
            is None
        ):
            continue  # an entry without a date stays some tracker's, as a manual choice stays
        if (
            take is not None
            and row.classification is not None
            and row.rule_id != rule_id
            and want.rule_id != rule_id
        ):
            continue  # another rule's entry that the saved rule doesn't win: not this save's
        changes.append(want)
        if changed is not None:
            changed.append(before(row))
        if (
            want.classification is not None
            and row.classification is None
            and (rule_id is None or want.rule_id == rule_id)
        ):
            newly_sorted.append(row.id)
    await tx.write_rule_states(session, household_id, changes)
    await refresh_rule_months(session, household_id, rule_id=rule_id, ids=ids)
    if rule_id is not None:
        # Rows that fell to another rule are not the saved rule's: they take their new rule's month.
        await refresh_rule_months(session, household_id, ids=[c.id for c in changes])
    return newly_sorted


async def suggest_after_clear(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, RuleSpec]:
    """Give rows a person just cleared the matching rule's categories back as suggestions.

    Picking a category drops a row's suggestion, and nothing else looks at the row again
    until a sync or a rule save. This never sorts it: a Clear the rule undid at once would
    look like a Clear that did nothing. A one-category rule is suggested like any other.
    Returns each suggesting rule by row, for a list that shows it without a refetch.
    """
    specs = await load_specs(session, household_id)
    facts = await tracker_facts.get(session, household_id)
    changes: list[tx.RuleState] = []
    suggesting: dict[uuid.UUID, RuleSpec] = {}
    for row in await tx.rule_candidates(session, household_id, ids=ids):
        if row.classification is not None:
            continue
        win = _win(row, specs, facts)
        suggested = win if win is not None and win.action == "categorise" else None
        if suggested:
            suggesting[row.id] = suggested
        if (suggested.id if suggested else None) != row.suggested_rule_id:
            changes.append(
                tx.RuleState(row.id, None, None, None, suggested.id if suggested else None)
            )
    await tx.write_rule_states(session, household_id, changes)
    return suggesting


def _pattern(raw: str) -> str:
    pattern = normalise(raw)
    if not pattern:
        raise BadRequest("The pattern needs at least one word without digits")
    return pattern


async def _check_categories(session: AsyncSession, ids: Sequence[uuid.UUID]) -> None:
    known = {
        c.id: c
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
    }
    for cid in ids:
        if cid not in known:
            raise NotFound("Category not found")
        if known[cid].archived_at is not None:
            raise Conflict(f"'{known[cid].name}' is archived; restore it to use it in a rule")


async def _checked_schedule(
    session: AsyncSession,
    wanted: Schedule,
    *,
    is_recurring: bool,
    action: str,
    category_ids: Sequence[uuid.UUID],
) -> Schedule:
    """The schedule a rule may keep: monthly unless it is a recurring bill (R8 resets it)."""
    if not is_recurring:
        return Schedule()
    if wanted.frequency == "monthly":
        return wanted
    kinds = {
        c.id: c.kind
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
    }
    if action != "categorise" or len(category_ids) != 1 or kinds.get(category_ids[0]) == "income":
        raise Unprocessable("Only a recurring bill has a schedule")
    return wanted


async def _replace_options(
    session: AsyncSession, rule_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> None:
    await session.execute(
        delete(CategorisationRuleOption).where(CategorisationRuleOption.rule_id == rule_id)
    )
    for position, cid in enumerate(ids):
        session.add(CategorisationRuleOption(rule_id=rule_id, category_id=cid, position=position))
    await session.flush()


async def count_rules_offering(session: AsyncSession, category_id: uuid.UUID) -> int:
    """How many rules offer the category."""
    return int(
        (
            await session.execute(
                select(func.count(func.distinct(CategorisationRuleOption.rule_id))).where(
                    CategorisationRuleOption.category_id == category_id
                )
            )
        ).scalar_one()
    )


async def move_category_options(session: AsyncSession, from_id: uuid.UUID, to_id: uuid.UUID) -> int:
    """Every rule offering `from_id` offers `to_id` in its place and position; a rule that
    already offered `to_id` keeps the first of the two positions and no duplicate. Returns
    how many rules changed."""
    rule_ids = list(
        (
            await session.execute(
                select(CategorisationRuleOption.rule_id).where(
                    CategorisationRuleOption.category_id == from_id
                )
            )
        ).scalars()
    )
    options = await _options(session, rule_ids)
    for rule_id in rule_ids:
        moved: list[uuid.UUID] = []
        for cid in options[rule_id]:
            cid = to_id if cid == from_id else cid
            if cid not in moved:
                moved.append(cid)
        await _replace_options(session, rule_id, moved)
    return len(rule_ids)


async def _get(
    session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID
) -> CategorisationRule:
    rule = await session.get(CategorisationRule, rule_id)
    if rule is None or rule.household_id != household_id:
        raise NotFound("Rule not found")
    return rule


@asynccontextmanager
async def _unique_guard(session: AsyncSession) -> AsyncIterator[None]:
    """Run an edit in a savepoint so a duplicate pattern undoes only that edit.

    Make the edit inside the block: entering the savepoint flushes first, so an edit made
    before it would fail in the outer transaction and poison the whole session.
    """
    try:
        async with session.begin_nested():
            yield
            await session.flush()
    except IntegrityError as exc:
        raise Conflict("A rule with this pattern and amount already exists") from exc


async def _saved(session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID) -> RuleOut:
    return (await rule_map(session, household_id))[rule_id]


def saved_out(rule: RuleOut, applied: AppliedIds, years: list[RuleSavedYear]) -> RuleSavedOut:
    """What a save answers: the rule, and what it sorted and adopted."""
    return RuleSavedOut(
        rule=rule,
        applied=applied.newly_sorted,
        adopted=len(applied.adopted),
        applied_ids=list(applied),
        years=years,
    )


async def _adopt(
    session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> list[uuid.UUID]:
    """Take the confirmed hand-sorted entries that still agree with the saved rule."""
    if not ids:
        return []
    specs = await load_specs(session, household_id)
    spec = next((r for r in specs if r.id == rule_id), None)
    outcome = _outcome(spec) if spec else None
    if spec is None or outcome is None:
        return []
    rows = await tx.rows_by_ids(session, household_id, list(dict.fromkeys(ids)))
    facts = await tracker_facts.get(session, household_id)
    agreeing = [r.id for r in rows if _agrees(r, spec, specs, facts)]
    return await tx.adopt_into_rule(
        session,
        household_id,
        rule_id,
        agreeing,
        classification=outcome[0],
        category_id=outcome[1],
    )


async def create_rule(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, body: RuleIn
) -> tuple[RuleOut, AppliedIds]:
    pattern = _pattern(body.pattern)
    await _check_categories(session, body.category_ids)
    if not body.is_recurring and body.schedule.frequency != "monthly":
        raise Unprocessable("Only a recurring bill has a schedule")
    wanted = await _checked_schedule(
        session,
        body.schedule,
        is_recurring=body.is_recurring,
        action=body.action,
        category_ids=body.category_ids,
    )
    rule = CategorisationRule(
        household_id=household_id,
        pattern=pattern,
        action=body.action,
        is_recurring=body.is_recurring,
        enabled=body.enabled,
        months_earlier=body.month_shift.months_earlier,
        next_month_from_day=body.month_shift.next_month_from_day,
        amount=body.amount.value if body.amount else None,
        amount_currency=body.amount.currency if body.amount else None,
        label=body.label,
        frequency=wanted.frequency,
        due_month=wanted.due_month,
        months=wanted.months,
    )
    async with _unique_guard(session):
        session.add(rule)
    await _replace_options(session, rule.id, body.category_ids)
    applied = await apply_rules(session, household_id, rule_id=rule.id) if body.apply else []
    adopted = await _adopt(session, household_id, rule.id, body.adopt_ids)
    await refresh_rule_months(session, household_id, ids=adopted)
    applied = AppliedIds(applied, adopted)
    await audit(
        session,
        "rule.created",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(rule.id),
        metadata={"applied": applied.newly_sorted, "adopted": len(adopted)},
    )
    await session.flush()
    return await _saved(session, household_id, rule.id), applied


async def _settle(
    session: AsyncSession,
    household_id: uuid.UUID,
    rule_id: uuid.UUID,
    category_ids: Sequence[uuid.UUID],
    *,
    apply: bool,
    adopt_ids: Sequence[uuid.UUID],
    changed: list[tx.Snapshot] | None = None,
) -> AppliedIds:
    """An edited rule's options, then the entries it sorts and adopts, and their months.

    Adopted rows are not in `changed`: the caller reads `adopt_ids` before, if it needs them.
    """
    await _replace_options(session, rule_id, category_ids)
    applied = (
        await apply_rules(session, household_id, rule_id=rule_id, changed=changed) if apply else []
    )
    await session.flush()
    adopted = await _adopt(session, household_id, rule_id, adopt_ids)
    await refresh_rule_months(session, household_id, rule_id=rule_id)
    return AppliedIds(applied, adopted)


async def give_bill_a_pattern(
    session: AsyncSession,
    household_id: uuid.UUID,
    bill: CategorisationRule,
    body: BillLinkIn,
    *,
    changed: list[tx.Snapshot],
) -> AppliedIds:
    """A bill added by hand becomes a rule: the pattern, label, schedule and category it is
    linked with, then the entries it sorts and adopts as any rule save does."""
    await _check_categories(session, body.category_ids)
    wanted = await _checked_schedule(
        session,
        body.schedule,
        is_recurring=True,
        action="categorise",
        category_ids=body.category_ids,
    )
    async with _unique_guard(session):
        bill.pattern = _pattern(body.pattern)
        bill.label = body.label if body.label is not None else bill.label
        schedule.put(bill, wanted)
        bill.months_earlier = body.month_shift.months_earlier
        bill.next_month_from_day = body.month_shift.next_month_from_day
    return await _settle(
        session,
        household_id,
        bill.id,
        body.category_ids,
        apply=body.apply,
        adopt_ids=body.adopt_ids,
        changed=changed,
    )


async def update_rule(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    rule_id: uuid.UUID,
    body: RulePatch,
    *,
    changed: list[tx.Snapshot] | None = None,
) -> tuple[RuleOut, AppliedIds]:
    """Edit a rule with a pattern. `changed` receives the entries' states before the save
    re-sorts them (see `apply_rules`)."""
    rule = await _get(session, household_id, rule_id)
    if rule.pattern is None:
        # A bill added by hand is edited through the bills routes.
        raise NotFound("Rule not found")
    action = body.action or rule.action
    current = (await _options(session, [rule.id]))[rule.id]
    category_ids = body.category_ids if body.category_ids is not None else current
    if body.action is not None and body.action != "categorise" and body.category_ids is None:
        category_ids = []
    try:
        _check_options(action, category_ids)
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc
    await _check_categories(session, [c for c in category_ids if c not in current])
    is_recurring = body.is_recurring if body.is_recurring is not None else rule.is_recurring
    if body.schedule is not None and not is_recurring and body.schedule.frequency != "monthly":
        raise Unprocessable("Only a recurring bill has a schedule")
    wanted = await _checked_schedule(
        session,
        body.schedule if body.schedule is not None else schedule.of(rule),
        is_recurring=is_recurring,
        action=action,
        category_ids=category_ids,
    )
    async with _unique_guard(session):
        if body.pattern is not None:
            rule.pattern = _pattern(body.pattern)
        rule.action = action
        if body.is_recurring is not None:
            rule.is_recurring = body.is_recurring
        if body.enabled is not None:
            rule.enabled = body.enabled
        schedule.put(rule, wanted)
        if body.month_shift is not None:
            rule.months_earlier = body.month_shift.months_earlier
            rule.next_month_from_day = body.month_shift.next_month_from_day
        if "amount" in body.model_fields_set:
            rule.amount = body.amount.value if body.amount else None
            rule.amount_currency = body.amount.currency if body.amount else None
        if "label" in body.model_fields_set:
            rule.label = body.label
    applied = await _settle(
        session,
        household_id,
        rule.id,
        category_ids,
        apply=body.apply,
        adopt_ids=body.adopt_ids,
        changed=changed,
    )
    await audit(
        session,
        "rule.updated",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(rule.id),
        metadata={"applied": applied.newly_sorted, "adopted": len(applied.adopted)},
    )
    await session.flush()
    return await _saved(session, household_id, rule.id), applied


async def delete_rule(
    session: AsyncSession, household_id: uuid.UUID, actor_id: uuid.UUID, rule_id: uuid.UUID
) -> None:
    rule = await _get(session, household_id, rule_id)
    await tx.detach_rule(session, household_id, rule.id)
    await session.delete(rule)
    await audit(
        session,
        "rule.deleted",
        actor_user_id=actor_id,
        target_type="categorisation_rule",
        target_id=str(rule_id),
        metadata={},
    )
    await session.flush()


def _preview_row(r: tx.TxRow) -> PreviewRowOut:
    return PreviewRowOut(
        id=r.id,
        effective_date=r.effective_date,
        description=display_description(r.counterparty_name, r.remittance_information),
        amount=r.amount,
        currency=r.currency,
        classification=r.classification,
        category_id=r.category_id,
    )


async def _preview_spec(
    session: AsyncSession, household_id: uuid.UUID, body: RulePreviewIn, pattern: str
) -> tuple[RuleSpec, list[RuleSpec]] | None:
    """The rule being previewed as it would be saved, and every rule it would compete with."""
    if body.action is None:
        return None
    existing = (
        await session.get(CategorisationRule, body.exclude_rule_id)
        if body.exclude_rule_id
        else None
    )
    if existing is not None and existing.household_id != household_id:
        existing = None
    shift = body.month_shift
    spec = RuleSpec(
        existing.id if existing else uuid.uuid4(),
        pattern,
        body.action,
        tuple(body.category_ids),
        existing.created_at if existing else datetime.now(UTC),
        shift.months_earlier,
        shift.next_month_from_day,
        amount=body.amount.value if body.amount else None,
        amount_currency=body.amount.currency if body.amount else None,
    )
    others = [r for r in await load_specs(session, household_id) if r.id != spec.id]
    return spec, [*others, spec]


def _adoptable(
    body: RulePreviewIn,
    previewed: tuple[RuleSpec, list[RuleSpec]] | None,
    hits: list[tx.TxRow],
    facts: TrackerFacts,
) -> list[tx.TxRow]:
    """Hand-sorted hits that would agree with the rule being previewed, newest first."""
    shift = body.month_shift
    if previewed is None or (not shift.months_earlier and shift.next_month_from_day is None):
        return []
    spec, specs = previewed
    return [r for r in hits if _agrees(r, spec, specs, facts)]


def _moves_month(
    row: tx.TxRow,
    body: RulePreviewIn,
    previewed: tuple[RuleSpec, list[RuleSpec]] | None,
    facts: TrackerFacts,
) -> bool:
    """Whether saving the previewed rule would move this hit to another month.

    Only rows the save makes (or keeps) the rule's: unsorted ones it would sort when applied,
    its own, and (with an amount) those it would take from another rule. A person's month, a
    hand-sorted entry (adoptable ones too: that depends on a choice still to come) and any other
    rule's row stay where they are.
    """
    shift = body.month_shift
    if row.counts_in_source == "manual":
        return False
    if rule_month(shift.months_earlier, shift.next_month_from_day, row.effective_date) is None:
        return False
    if row.classification is None:
        if not body.apply:
            return False
        if previewed is None:
            return True
        spec, specs = previewed
        want = _desired(row, specs, facts)
        return want.rule_id == spec.id and want.classification is not None
    return (
        body.exclude_rule_id is not None
        and row.triage_source == "rule"
        and row.rule_id == body.exclude_rule_id
    ) or _taken(row, body, previewed, facts)


def _taken(
    row: tx.TxRow,
    body: RulePreviewIn,
    previewed: tuple[RuleSpec, list[RuleSpec]] | None,
    facts: TrackerFacts,
) -> bool:
    """Another rule's entry that saving this rule, with its amount, would take.

    Mirrors the save: only an entry a rule sorted alone (a pick among its suggestions is a
    person's choice), and only when the saved rule would itself sort it (a shortlist doesn't).
    """
    if previewed is None or body.amount is None or not body.apply:
        return False
    if row.triage_source != "rule" or row.suggested_rule_id is not None:
        return False
    spec, specs = previewed
    return row.rule_id != spec.id and _desired(row, specs, facts).rule_id == spec.id


async def preview(
    session: AsyncSession, household_id: uuid.UUID, body: RulePreviewIn, *, today: date
) -> RulePreviewOut:
    pattern = normalise(body.pattern)
    # Dated entries only: one without a date has none to fall in the window, though a save may
    # still sort it (on a tracker's own account), so the count can be lower than what it sorts.
    rows = await tx.booked_rows(session, household_id, today - timedelta(days=365), today)
    want = body.amount
    hits = [
        r
        for r in rows
        if matches(pattern, match_text(r.counterparty_name, r.remittance_information))
        and amount_fits(
            want.value if want else None, want.currency if want else None, r.amount, r.currency
        )
    ]
    previewed = await _preview_spec(session, household_id, body, pattern)
    facts = await tracker_facts.get(session, household_id)
    moves_month = sum(1 for r in hits if _moves_month(r, body, previewed, facts))
    if body.month:
        start, end = month_bounds(body.month)
        unsorted_in_month = sum(
            1 for r in hits if r.classification is None and start <= r.effective_date <= end
        )
    else:
        unsorted_in_month = sum(1 for r in hits if r.classification is None)
    adoptable = _adoptable(body, previewed, hits, facts)
    # An adoptable entry has its own line ("you'll choose"); it is not also "already
    # categorised differently — they won't change".
    offered = {r.id for r in adoptable}
    sorted_hits = [
        r
        for r in hits
        if r.classification is not None
        and r.id not in offered
        and (r.triage_source != "rule" or r.rule_id != body.exclude_rule_id)
        and not _taken(r, body, previewed, facts)
    ]
    overlaps = [
        RuleOverlapOut(id=r.id, pattern=_pat(r), amount=_amount(r), label=r.label)
        for r in await _rules(session, household_id)
        if r.id != body.exclude_rule_id
        and pattern
        and (matches(_pat(r), pattern) or matches(pattern, _pat(r)))
    ]
    return RulePreviewOut(
        pattern=pattern,
        matches=len(hits),
        unsorted_in_month=unsorted_in_month,
        samples=[_preview_row(r) for r in hits[:5]],
        already_sorted=len(sorted_hits),
        already_sorted_samples=[_preview_row(r) for r in sorted_hits[:5]],
        overlaps=overlaps,
        moves_month=moves_month,
        adoptable=[_preview_row(r) for r in adoptable[:50]],
        adoptable_total=len(adoptable),
        adoptable_ids=[r.id for r in adoptable[:500]],
    )
