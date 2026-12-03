"""Triage orchestration: turning requests into banking writes, rules and page responses."""

from __future__ import annotations

import base64
import binascii
import uuid
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Literal, cast

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import BadRequest, Conflict, NotFound
from finpanel.core.registry import TrackerFacts, tracker_facts
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.categories import service as categories
from finpanel.modules.expenses import rules, transfers
from finpanel.modules.expenses import schedule as schedule_of
from finpanel.modules.expenses.errors import Unprocessable
from finpanel.modules.expenses.normalise import display_description, search_text
from finpanel.modules.expenses.rules import month_bounds
from finpanel.modules.expenses.schemas import (
    BulkTriageIn,
    CountsOut,
    MonthIn,
    Order,
    Outcome,
    OutcomeCategory,
    OutcomeTransfer,
    PeerOut,
    RestoreIn,
    RuleAmount,
    RuleOut,
    RuleRefOut,
    Schedule,
    TransactionOut,
    TransactionPageOut,
    TriageIn,
    TriageOut,
    TriageSnapshot,
)
from finpanel.modules.household import service as household_service

Direction = Literal["older", "newer"]


# A cursor's fourth field, present only at an entry without a date (a tracker's list).
_UNDATED = "undated"


def encode_cursor(direction: Direction, pos: tx.Position) -> str:
    raw = f"{direction}|{pos.effective_date.isoformat()}|{pos.id}"
    if not pos.dated:
        raw += f"|{_UNDATED}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def decode_cursor(raw: str) -> tuple[Direction, tx.Position]:
    try:
        text = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)).decode()
        direction, day, id_, *rest = text.split("|")
        if direction not in ("older", "newer") or rest not in ([], [_UNDATED]):
            raise ValueError(direction)
        pos = tx.Position(date.fromisoformat(day), uuid.UUID(id_), dated=not rest)
        return cast(Direction, direction), pos
    except (ValueError, binascii.Error) as exc:  # UnicodeDecodeError is a ValueError
        raise BadRequest("Invalid cursor") from exc


def _peer(row: tx.TxRow | None) -> PeerOut | None:
    if row is None:
        return None
    return PeerOut(
        id=row.id,
        account_name=row.account_name,
        amount=row.amount,
        currency=row.currency,
        effective_date=row.effective_date,
    )


def snapshot_out(s: tx.Snapshot) -> TriageSnapshot:
    return TriageSnapshot.model_validate(s, from_attributes=True)


def _tracker_of(facts: TrackerFacts, row: tx.TxRow) -> uuid.UUID | None:
    """The tracker an entry counts in: its category's, else its account's."""
    if row.category_id is not None and row.category_id in facts.category_tracker:
        return facts.category_tracker[row.category_id]
    return facts.account_tracker.get(row.account_id)


async def _items(
    session: AsyncSession,
    household_id: uuid.UUID,
    rows: Sequence[tx.TxRow],
    first: date | None,
) -> list[TransactionOut]:
    """Rows as the list shows them. `first` is the listed month's first day, if a month is."""
    rule_by_id = await rules.rule_map(session, household_id)
    peer_ids = [r.transfer_peer_id for r in rows if r.transfer_peer_id]
    peers = {r.id: r for r in await tx.rows_by_ids(session, household_id, peer_ids)}
    possible = await transfers.possible_transfers(session, household_id, rows)
    facts = await tracker_facts.get(session, household_id)
    items = []
    for r in rows:
        rule = rule_by_id.get(r.rule_id) if r.rule_id else None
        suggested = rule_by_id.get(r.suggested_rule_id) if r.suggested_rule_id else None
        # A rule's options lead the picker while the row waits for a choice among them, and
        # after one: a row picked from them stays the rule's, so the others stay on top.
        if suggested and not (
            r.classification is None or (r.triage_source == "rule" and r.rule_id == suggested.id)
        ):
            suggested = None
        items.append(
            TransactionOut(
                id=r.id,
                account_id=r.account_id,
                account_name=r.account_name,
                effective_date=r.effective_date,
                booking_date=r.booking_date,
                amount=r.amount,
                currency=r.currency,
                status=cast(Literal["booked", "pending"], r.status),
                description=display_description(r.counterparty_name, r.remittance_information),
                counterparty_name=r.counterparty_name,
                remittance_information=r.remittance_information,
                classification=cast(
                    Literal["categorised", "transfer", "excluded"] | None, r.classification
                ),
                category_id=r.category_id,
                tracker_id=_tracker_of(facts, r),
                triage_source=cast(
                    Literal["manual", "rule", "transfer_match", "plan"] | None, r.triage_source
                ),
                rule=(
                    RuleRefOut(id=rule.id, pattern=rule.pattern, label=rule.label) if rule else None
                ),
                suggested_rule=(
                    RuleRefOut(id=suggested.id, pattern=suggested.pattern, label=suggested.label)
                    if suggested
                    else None
                ),
                shortlist=suggested.category_ids if suggested else [],
                transfer_peer=_peer(peers.get(r.transfer_peer_id)) if r.transfer_peer_id else None,
                possible_transfer=_peer(possible.get(r.id)),
                counts_in_month=r.reporting_month.strftime("%Y-%m"),
                counts_in_source=cast(Literal["manual", "rule"] | None, r.counts_in_source),
                counted_elsewhere=first is not None and r.reporting_month != first,
                source=cast(Literal["bank", "manual"], r.source),
                search_text=search_text(r.counterparty_name, r.remittance_information),
                date_known=r.date_known,
            )
        )
    return items


async def transaction_out(
    session: AsyncSession, household_id: uuid.UUID, transaction_id: uuid.UUID
) -> TransactionOut:
    """One entry exactly as the list shows it (outside any month's list)."""
    rows = await tx.rows_by_ids(session, household_id, [transaction_id])
    if not rows:
        raise NotFound("Transaction not found")
    return (await _items(session, household_id, rows, None))[0]


async def transaction_page(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    month: str | None,
    view: tx.View,
    category_id: uuid.UUID | None,
    account_id: uuid.UUID | None,
    rule_id: uuid.UUID | None,
    q: str | None,
    cursor: str | None,
    limit: int,
    order: Order = "desc",
    year: int | None = None,
    include_booked_elsewhere: bool = True,
    tracker_id: uuid.UUID | None = None,
    period: str | None = None,
    no_category: bool = False,
) -> TransactionPageOut:
    if month is not None and year is not None:
        raise BadRequest("Give a month or a year, not both")
    first = month_bounds(month)[0] if month else None
    tracker_year: int | None = None
    if tracker_id is None:
        if period is not None:
            raise Unprocessable("A period belongs to a tracker's list")
        if no_category:
            raise Unprocessable("No category belongs to a tracker's list")
    else:
        if month is not None or year is not None or view != "all" or rule_id is not None:
            raise Unprocessable("A tracker's list takes a period, not a month, year, view or rule")
        if no_category and category_id is not None:
            raise Unprocessable("Give a category or no category, not both")
        if tracker_id not in (await tracker_facts.get(session, household_id)).kinds:
            raise NotFound("Tracker not found")
        if period not in (None, "all"):
            tracker_year = int(period)
    f = tx.TxFilter(
        household_id,
        None,
        None,
        view,
        category_id,
        account_id,
        rule_id,
        q,
        month=first,
        include_booked_elsewhere=include_booked_elsewhere,
        year=year,
        tracker_id=tracker_id,
        reporting_year=tracker_year,
        no_category=no_category,
    )
    older = newer = None
    if cursor:
        direction, pos = decode_cursor(cursor)
        older, newer = (pos, None) if direction == "older" else (None, pos)
    oldest_first = order == "asc"
    page = await tx.list_transactions(
        session, f, oldest_first=oldest_first, older_than=older, newer_than=newer, limit=limit
    )
    items = await _items(session, household_id, page.rows, first)
    return TransactionPageOut(
        items=items,
        total=page.total,
        start_index=page.start_index,
        next_cursor=(
            encode_cursor("newer" if oldest_first else "older", page.rows[-1].position)
            if page.has_next
            else None
        ),
        prev_cursor=(
            encode_cursor("older" if oldest_first else "newer", page.rows[0].position)
            if page.has_prev
            else None
        ),
    )


async def counts(session: AsyncSession, household_id: uuid.UUID, month: str | None) -> CountsOut:
    first = month_bounds(month)[0] if month else None
    c = await tx.count_views(session, household_id, first)
    latest = await tx.latest_unsorted_date(session, household_id)
    return CountsOut(**c, latest_unsorted_month=latest.strftime("%Y-%m") if latest else None)


async def usable_category(session: AsyncSession, category_id: uuid.UUID) -> None:
    for c in await categories.list_categories(session, include_archived=True, trackers="all"):
        if c.id == category_id:
            if c.archived_at is not None:
                raise Conflict(f"'{c.name}' is archived; restore it to use it")
            return
    raise NotFound("Category not found")


async def check_allowed(
    session: AsyncSession,
    household_id: uuid.UUID,
    category_id: uuid.UUID,
    account_ids: Sequence[uuid.UUID],
) -> None:
    """A tracker's own account takes only its tracker's categories (and they only its own)."""
    facts = await tracker_facts.get(session, household_id)
    if any(not facts.allows(category_id, a) for a in set(account_ids)):
        raise Conflict("This account belongs to a tracker: use one of its categories")


def no_date_kept(description: str) -> str:
    """A write that would leave an entry without a date in no tracker's category."""
    return (
        f"\u201c{description}\u201d has no date, so it can only be in a tracker's category. "
        "Give it a date first, with Edit transaction in its \u22ef menu."
    )


def _description(row: tx.TxRow) -> str:
    return display_description(row.counterparty_name, row.remittance_information)


async def _keep_dateless_tracked(
    session: AsyncSession,
    household_id: uuid.UUID,
    outcomes: Sequence[tuple[tx.TxRow, uuid.UUID | None]],
) -> None:
    """An entry without a date counts only in a tracker, so it stays some tracker's: on a
    shared account, every row given here without a date must end in a tracker's category
    (each row paired with the category it would end in, None for none). Refuses the whole
    write when any would not; a selection of one names its entry."""
    if all(row.date_known for row, _ in outcomes):
        return
    facts = await tracker_facts.get(session, household_id)
    stray = [
        row
        for row, category_id in outcomes
        if not row.date_known and facts.tracker_of(row.account_id, category_id) is None
    ]
    if not stray:
        return
    if len(outcomes) == 1:
        raise Conflict(no_date_kept(_description(stray[0])))
    if len(stray) == 1:
        raise Conflict(
            "1 of these entries has no date, so it can only be in a tracker's category. "
            "Give it a date first, or leave it out of the selection."
        )
    raise Conflict(
        f"{len(stray)} of these entries have no date, so they can only be in a tracker's "
        "category. Give them a date first, or leave them out of the selection."
    )


def _restored(
    rows: Mapping[uuid.UUID, tx.TxRow], snapshots: Sequence[tx.Snapshot | TriageSnapshot]
) -> list[tuple[tx.TxRow, uuid.UUID | None]]:
    """Each row an undo puts back, with the category it would end in."""
    return [
        (rows[s.id], s.category_id if s.classification == "categorised" else None)
        for s in snapshots
        if s.id in rows
    ]


async def keep_dateless_tracked_after(
    session: AsyncSession, household_id: uuid.UUID, snapshots: Sequence[tx.Snapshot]
) -> None:
    """An undo's snapshots (outside the triage undo) never leave an entry without a date in no
    tracker: the same refusal as `restore`."""
    rows = {r.id: r for r in await tx.rows_by_ids(session, household_id, [s.id for s in snapshots])}
    await _keep_dateless_tracked(session, household_id, _restored(rows, snapshots))


async def _write(
    session: AsyncSession, household_id: uuid.UUID, ids: list[uuid.UUID], outcome: Outcome
) -> list[tx.Snapshot]:
    category_id = outcome.category_id if isinstance(outcome, OutcomeCategory) else None
    if category_id is not None:
        await usable_category(session, category_id)
    rows = await tx.rows_by_ids(session, household_id, ids)
    await _keep_dateless_tracked(session, household_id, [(r, category_id) for r in rows])
    if isinstance(outcome, OutcomeCategory):
        await check_allowed(
            session, household_id, outcome.category_id, [r.account_id for r in rows]
        )
        snaps = await tx.set_outcome(
            session,
            household_id,
            ids,
            classification="categorised",
            category_id=outcome.category_id,
        )
        # One of the categories a rule suggested: the rule decided, the person only chose
        # among its options, so the row is the rule's (its lightning, Edit rule, no Create).
        rule_by_id = await rules.rule_map(session, household_id)
        suggested = [
            (s.id, s.suggested_rule_id)
            for s in snaps
            if s.suggested_rule_id is not None
            and (r := rule_by_id.get(s.suggested_rule_id)) is not None
            and r.enabled
            and outcome.category_id in r.category_ids
        ]
        await tx.attribute_to_rules(session, household_id, suggested)
        await rules.refresh_rule_months(session, household_id, ids=[i for i, _ in suggested])
        return snaps
    if isinstance(outcome, OutcomeTransfer):
        if outcome.peer_id is not None:
            await transfers.check_pair(session, household_id, ids[0], outcome.peer_id)
            return await tx.pair_transfer(
                session, household_id, ids[0], outcome.peer_id, source="manual"
            )
        return await tx.set_outcome(session, household_id, ids, classification="transfer")
    return await tx.set_outcome(session, household_id, ids, classification="excluded")


async def triage_one(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    transaction_id: uuid.UUID,
    body: TriageIn,
) -> TriageOut:
    snaps = await _write(session, household_id, [transaction_id], body.outcome)
    rule: RuleOut | None = None
    applied = 0
    if body.remember is not None:
        rule, applied_ids = await rules.create_rule(session, household_id, actor_id, body.remember)
        applied = applied_ids.newly_sorted
    return TriageOut(previous=[snapshot_out(s) for s in snaps], rule=rule, applied=applied)


async def triage_bulk(
    session: AsyncSession, household_id: uuid.UUID, body: BulkTriageIn
) -> TriageOut:
    snaps = await _write(session, household_id, list(body.ids), body.outcome)
    return TriageOut(previous=[snapshot_out(s) for s in snaps], rule=None, applied=0)


async def clear(
    session: AsyncSession, household_id: uuid.UUID, transaction_id: uuid.UUID
) -> TriageOut:
    await _keep_dateless_tracked(
        session,
        household_id,
        [(r, None) for r in await tx.rows_by_ids(session, household_id, [transaction_id])],
    )
    snaps = await tx.clear_outcome(session, household_id, [transaction_id])
    suggesting = (await rules.suggest_after_clear(session, household_id, [transaction_id])).get(
        transaction_id
    )
    return TriageOut(
        previous=[snapshot_out(s) for s in snaps],
        rule=None,
        applied=0,
        shortlist=list(suggesting.options) if suggesting else [],
        suggested_rule=(
            RuleRefOut(id=suggesting.id, pattern=suggesting.pattern, label=suggesting.label)
            if suggesting
            else None
        ),
    )


async def restore(session: AsyncSession, household_id: uuid.UUID, body: RestoreIn) -> None:
    known = {
        c.id
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
    }
    if any(s.category_id is not None and s.category_id not in known for s in body.previous):
        raise NotFound("Category not found")
    # An undo puts back what was there, never a household category onto a tracker's own
    # account (or the other way round): the account may have changed hands since.
    facts = await tracker_facts.get(session, household_id)
    if not facts.empty:
        rows = {
            r.id: r
            for r in await tx.rows_by_ids(session, household_id, [s.id for s in body.previous])
        }
        for s in body.previous:
            if s.category_id is not None and s.id in rows:
                if not facts.allows(s.category_id, rows[s.id].account_id):
                    raise Conflict("This account belongs to a tracker: use one of its categories")
        # Nor does it leave an entry without a date in no tracker.
        await _keep_dateless_tracked(session, household_id, _restored(rows, body.previous))
    valid_rules = set(await rules.rule_map(session, household_id))
    await tx.restore(
        session,
        household_id,
        [tx.Snapshot(**s.model_dump()) for s in body.previous],
        valid_rule_ids=valid_rules,
    )


async def set_month(
    session: AsyncSession,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    transaction_id: uuid.UUID,
    body: MonthIn,
    *,
    today: date,
) -> TriageOut:
    rows = await tx.rows_by_ids(session, household_id, [transaction_id])
    if not rows:
        raise NotFound("Transaction not found")
    if not rows[0].date_known:
        raise Conflict(
            f"\u201c{_description(rows[0])}\u201d has no date, so it has no month to move. "
            "Give it a date first, with Edit transaction in its \u22ef menu."
        )
    booked = rows[0].effective_date.replace(day=1)
    target = month_bounds(body.month)[0] if body.month else None
    if target is not None:
        distance = abs((target.year - booked.year) * 12 + target.month - booked.month)
        if distance > tx.MAX_MONTH_SHIFT:
            raise Unprocessable("Choose a month within a year of when it was booked")
        if target > today.replace(day=1):
            raise Unprocessable("An entry can't count in a month that hasn't started")
    snap = await tx.set_counts_in_month(session, household_id, transaction_id, target)
    if target is None:
        # Back to the booked month, or to the rule's month when a shifting rule sorted it.
        await rules.refresh_rule_months(session, household_id, ids=[transaction_id])
    await audit(
        session,
        "transaction.month_set",
        actor_user_id=actor_id,
        target_type="bank_transaction",
        target_id=str(transaction_id),
        metadata={
            "from": snap.counts_in_month.isoformat() if snap.counts_in_month else None,
            "to": target.isoformat() if target else None,
        },
    )
    return TriageOut(previous=[snapshot_out(snap)], rule=None, applied=0)


ESTIMATE_MONTHS = 6
LOOKBACK_MONTHS = 24
_ZERO = Decimal("0")
_CENT = Decimal("0.01")


@dataclass(frozen=True)
class Expectation:
    """A recurring rule's part in one month: an income to wait for, or a bill to expect."""

    rule_id: uuid.UUID
    # The rule's label, else its pattern; `named` when it is the label.
    label: str
    named: bool
    # The exact amount the rule matches, when it has one: two unnamed rules on one pattern
    # are told apart by it.
    rule_amount: RuleAmount | None
    kind: Literal["income", "bill"]
    # None only for a bill added by hand (`planned`): it has no category until it is linked.
    category_id: uuid.UUID | None
    # Positive. `average`: the mean of the rule's last six months with entries before this
    # one, by the month they count in. `last_payment`: a quarterly or yearly bill's most
    # recent such month. `entered`: the amount a person typed, when nothing has been paid
    # yet. `none`: 0, nothing known.
    estimate: Decimal
    months: int
    basis: Literal["average", "last_payment", "entered", "none"]
    schedule: Schedule
    # False in a month a quarterly or yearly bill does not fall due: the plan leaves it out.
    due: bool
    # A bill added by hand: no pattern, so nothing has been seen to pay it.
    planned: bool
    planned_amount: Decimal | None
    # Positive. An income, or a quarterly or yearly bill: what counts in this month so far.
    # A monthly bill: what was booked in it, whatever month it counts in (the money has
    # left). None while nothing has.
    settled: Decimal | None


def _add_months(d: date, n: int) -> date:
    index = d.year * 12 + d.month - 1 + n
    return date(index // 12, index % 12 + 1, 1)


def _magnitude(signed: Decimal, sign: Decimal) -> Decimal:
    return max(_ZERO, (sign * signed).quantize(_CENT, rounding=ROUND_HALF_UP))


async def recurring_expectations(
    session: AsyncSession, household_id: uuid.UUID, month: date
) -> list[Expectation]:
    """The incomes and bills `month` (a first day) can expect, from the recurring rules."""
    found = await rules.recurring_rules(session, household_id)
    if not found:
        return []
    currency = (await household_service.require_household(session)).base_currency
    kinds = {
        c.id: c.kind
        for c in await categories.list_categories(session, include_archived=True, trackers="all")
    }
    ids = [r.id for r in found]
    history = await tx.rule_month_totals(
        session,
        household_id,
        ids,
        _add_months(month, -LOOKBACK_MONTHS),
        _add_months(month, -1),
        currency,
        by="reporting",
    )
    counted = await tx.rule_month_totals(
        session, household_id, ids, month, month, currency, by="reporting"
    )
    booked = await tx.rule_month_totals(
        session, household_id, ids, month, month, currency, by="booked"
    )
    newest_first = sorted(history.items(), key=lambda kv: kv[0][1], reverse=True)
    out: list[Expectation] = []
    for rule in found:
        rid, category_id = rule.id, rule.category_id
        income = category_id is not None and kinds.get(category_id) == "income"
        sign = Decimal(1) if income else Decimal(-1)
        scheduled = rule.schedule.frequency != "monthly"
        recent = [v for (r, _), v in newest_first if r == rid]
        entered = rule.planned_amount
        months_used = 0
        if scheduled and recent:
            basis, months_used = "last_payment", 1
            estimate = _magnitude(recent[0], sign)
        elif not scheduled and recent:
            basis, months_used = "average", len(recent[:ESTIMATE_MONTHS])
            estimate = _magnitude(sum(recent[:ESTIMATE_MONTHS], _ZERO) / months_used, sign)
        elif entered is not None:
            basis, estimate = "entered", _magnitude(entered, Decimal(1))
        else:
            basis, estimate = "none", _ZERO.quantize(_CENT)
        now = (counted if income or scheduled else booked).get((rid, month))
        out.append(
            Expectation(
                rule_id=rid,
                label=rule.name,
                named=rule.named,
                rule_amount=rule.amount,
                kind="income" if income else "bill",
                category_id=category_id,
                estimate=estimate,
                months=months_used,
                basis=basis,  # type: ignore[arg-type]
                schedule=rule.schedule,
                due=schedule_of.is_due(rule.schedule, month),
                planned=rule.planned,
                planned_amount=entered,
                settled=_magnitude(now, sign) if now is not None else None,
            )
        )
    return sorted(out, key=lambda e: (e.kind != "income", e.label))
