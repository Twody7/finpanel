"""Banking's query and write surface for transactions, used by modules/expenses.

Deliberately generic: it knows the triage columns exist but not what a rule is, which
categories are income, or how totals are presented. That meaning lives in modules/expenses,
which reaches this table only through these functions.

Every Expenses-scoped query (lists, view counts, the latest unsorted month, category totals,
month stats, sorted counts, rule usage, a bill's link candidates) sees `in_expenses`: the
accounts shown in Expenses (`account.in_expenses`) plus what a tracker's counted side adds
(`TrackerFacts`, fetched once per call). An entry whose day nobody knows (`date_known`
false: a manual entry that is some tracker's) is never in that scope.
Everything else here (lookups by id, rule candidates and previews, transfer candidates, the
plan's outgoing rows and rule totals, import month counts, deletes) sees every account.
"""

from __future__ import annotations

import typing
import uuid
from calendar import monthrange
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import (
    ColumnElement,
    CursorResult,
    Date,
    DateTime,
    Select,
    and_,
    case,
    cast,
    delete,
    extract,
    false,
    func,
    literal_column,
    or_,
    select,
    tuple_,
    update,
)
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from finpanel.core.errors import AppError, Conflict, NotFound
from finpanel.core.registry import TrackerFacts, tracker_facts
from finpanel.modules.banking.models import Account, BankTransaction, is_wallet

View = Literal["triage", "rule", "all"]
T = BankTransaction

# The month an entry counts in on the Expenses page (sub-project 4): a person's or a rule's
# choice when set, else the month it was booked in. Balances, sync, dedupe and pairing never
# use it; every month-scoped Expenses query does. It compiles to the expression behind
# bank_transaction_reporting_month_ix, so Postgres can use that index: date_trunc on a bare
# date is only STABLE, so the date is cast to a timestamp first, and 'month' must stay an
# inline literal (a bound parameter would not match the indexed expression).
REPORTING_MONTH: ColumnElement[date] = func.coalesce(
    T.counts_in_month,
    cast(func.date_trunc(literal_column("'month'"), cast(T.effective_date, DateTime)), Date),
)
# The month an entry was booked in (its effective date's month), whatever it counts in.
BOOKED_MONTH: ColumnElement[date] = cast(
    func.date_trunc(literal_column("'month'"), cast(T.effective_date, DateTime)), Date
)


@dataclass(frozen=True)
class TxFilter:
    household_id: uuid.UUID
    date_from: date | None = None
    date_to: date | None = None
    view: View = "all"
    category_id: uuid.UUID | None = None
    account_id: uuid.UUID | None = None
    rule_id: uuid.UUID | None = None
    q: str | None = None
    # A month's list: rows counting in it, plus (unless switched off) rows booked in it that
    # count elsewhere, which the page shows greyed. date_from/date_to stay for other callers.
    month: date | None = None
    include_booked_elsewhere: bool = True
    # A year's list, by effective date: what a rule's "Matched this year" counts (see
    # `rule_year_conditions`). The API refuses it together with `month`.
    year: int | None = None
    # A tracker's page: its categories' entries (any account) and its own accounts' entries.
    # Expenses' scope does not apply, and `reporting_year` filters by counts-in year. The API
    # refuses it with `month`, `year`, `view` and `rule_id`.
    tracker_id: uuid.UUID | None = None
    reporting_year: int | None = None
    # A tracker's list only: its own accounts' entries with no outcome (what its figures'
    # "No category" lines sum, plus the pending ones).
    no_category: bool = False


@dataclass(frozen=True)
class Position:
    effective_date: date
    id: uuid.UUID
    # False for an entry without a date: a tracker's list puts those after every dated one.
    dated: bool = True


@dataclass(frozen=True)
class TxRow:
    id: uuid.UUID
    account_id: uuid.UUID
    account_name: str
    amount: Decimal
    currency: str
    status: str
    effective_date: date
    booking_date: date | None
    counterparty_name: str | None
    remittance_information: str | None
    classification: str | None
    category_id: uuid.UUID | None
    triage_source: str | None
    rule_id: uuid.UUID | None
    suggested_rule_id: uuid.UUID | None
    transfer_peer_id: uuid.UUID | None
    counts_in_month: date | None
    counts_in_source: str | None
    counterparty_iban: str | None = None
    source: str = "bank"
    date_known: bool = True

    @property
    def reporting_month(self) -> date:
        return self.counts_in_month or self.effective_date.replace(day=1)

    @property
    def position(self) -> Position:
        return Position(self.effective_date, self.id, self.date_known)


@dataclass(frozen=True)
class TxPage:
    rows: list[TxRow]
    total: int
    start_index: int
    # Rows before / after this page in the list's own order.
    has_prev: bool
    has_next: bool


def _row(t: BankTransaction, account_name: str) -> TxRow:
    return TxRow(
        id=t.id,
        account_id=t.account_id,
        account_name=account_name,
        amount=t.amount,
        currency=t.currency,
        status=t.status,
        effective_date=t.effective_date,
        booking_date=t.booking_date,
        counterparty_name=t.counterparty_name,
        remittance_information=t.remittance_information,
        classification=t.classification,
        category_id=t.category_id,
        triage_source=t.triage_source,
        rule_id=t.rule_id,
        suggested_rule_id=t.suggested_rule_id,
        transfer_peer_id=t.transfer_peer_id,
        counts_in_month=t.counts_in_month,
        counts_in_source=t.counts_in_source,
        counterparty_iban=t.counterparty_iban,
        source=t.source,
        date_known=t.date_known,
    )


def _select() -> Select[tuple[BankTransaction, str]]:
    return select(T, Account.display_name).join(Account, Account.id == T.account_id)


_UNSORTED = and_(T.classification.is_(None), T.status == "booked")
_KEY = tuple_(T.effective_date, T.id)


def shown_in_expenses(household_id: uuid.UUID) -> ColumnElement[bool]:
    """Entries of the accounts shown in Expenses (`account.in_expenses`).

    A subquery rather than a join, so every caller (including `_count`, which selects from
    the bare table) can add it as one more condition. The reporting-month index still serves
    the month filter beside it. `in_expenses` is the whole Expenses scope; this is its part
    that knows nothing of trackers.
    """
    return T.account_id.in_(
        select(Account.id).where(
            Account.household_id == household_id, Account.in_expenses.is_(True)
        )
    )


def _own_sides(
    facts: TrackerFacts, counts_under: Callable[[uuid.UUID], bool]
) -> ColumnElement[bool] | None:
    """Uncategorised booked entries on trackers' own accounts whose side counts in Expenses
    under a household category `counts_under` accepts; None when there are none.

    The side is the entry's sign (`OwnCounted`): money in by `positive_to`, money out by
    `negative_to`. A zero amount has no side.
    """
    positive = sorted(
        a
        for a, o in facts.own_counted.items()
        if o.positive_to is not None and counts_under(o.positive_to)
    )
    negative = sorted(
        a
        for a, o in facts.own_counted.items()
        if o.negative_to is not None and counts_under(o.negative_to)
    )
    sides = [
        *([and_(T.account_id.in_(positive), T.amount > 0)] if positive else []),
        *([and_(T.account_id.in_(negative), T.amount < 0)] if negative else []),
    ]
    if not sides:
        return None
    return and_(_UNSORTED, T.date_known.is_(True), or_(*sides))


def in_expenses(household_id: uuid.UUID, facts: TrackerFacts) -> ColumnElement[bool]:
    """The entries household Expenses lists: every Expenses-scoped query's scope.

    The accounts shown in Expenses, plus every entry in a tracker category whose side counts
    in Expenses (`facts.rollup`) whatever its account, plus the uncategorised booked entries
    on a tracker's own accounts whose side counts. So a counted category's total and its
    filtered list are the same set. An entry without a known date is never in it. Without
    trackers it is exactly `shown_in_expenses` (dateless entries exist only while one does).
    """
    shown = shown_in_expenses(household_id)
    if facts.empty:
        return shown
    terms = [shown]
    if facts.rollup:
        terms.append(T.category_id.in_(sorted(facts.rollup)))
    own = _own_sides(facts, lambda _target: True)
    if own is not None:
        terms.append(own)
    return and_(T.date_known.is_(True), or_(*terms) if len(terms) > 1 else shown)


def expenses_unsorted(facts: TrackerFacts) -> ColumnElement[bool]:
    """What Expenses offers to categorise: unsorted entries, never a tracker's own account's
    (they are the tracker's whether or not they have a category)."""
    if not facts.account_tracker:
        return _UNSORTED
    return and_(_UNSORTED, T.account_id.not_in(sorted(facts.account_tracker)))


def _decided(facts: TrackerFacts) -> ColumnElement[bool]:
    """Booked entries Expenses counts as sorted: the complement of `expenses_unsorted`, so
    booked = sorted + unsorted holds."""
    if not facts.account_tracker:
        return T.classification.is_not(None)
    return or_(T.classification.is_not(None), T.account_id.in_(sorted(facts.account_tracker)))


def _counted_under(
    category_ids: Collection[uuid.UUID], facts: TrackerFacts
) -> tuple[list[uuid.UUID], ColumnElement[bool] | None]:
    """What Expenses counts under these categories: the categories themselves plus the
    tracker categories rolling into them, and (second) the own-account uncategorised entries
    whose side counts under one of them, or None."""
    wanted = set(category_ids)
    rolled = sorted(c for c, target in facts.rollup.items() if target in wanted)
    return [*category_ids, *rolled], _own_sides(facts, lambda target: target in wanted)


def in_year(year: int) -> ColumnElement[bool]:
    """Entries whose effective date falls in `year` (not their counts-in month)."""
    return T.effective_date.between(date(year, 1, 1), date(year, 12, 31))


def _rule_conditions(household_id: uuid.UUID, facts: TrackerFacts) -> list[ColumnElement[bool]]:
    """The entries any rule matched, in Expenses' scope: every rule list's base."""
    return [
        T.household_id == household_id,
        in_expenses(household_id, facts),
        T.rule_id.is_not(None),
    ]


def rule_year_conditions(
    household_id: uuid.UUID, year: int, facts: TrackerFacts
) -> list[ColumnElement[bool]]:
    """The entries any rule matched in `year`: what the Rules tab counts per rule.

    The list its link opens (`TxFilter(rule_id=R, year=year)`) is built from these very
    conditions plus `rule_id == R` (see `_conditions`), so the figure and the list cannot
    disagree. Like every Expenses list, it is `in_expenses`' scope.
    """
    return [*_rule_conditions(household_id, facts), in_year(year)]


async def rule_years(
    session: AsyncSession,
    household_id: uuid.UUID,
    rule_id: uuid.UUID,
    ids: Sequence[uuid.UUID],
) -> dict[int, list[uuid.UUID]]:
    """Of `ids`, the ones the rule's list for each year holds (`TxFilter(rule_id, year)`).

    The year of an entry's effective date is the year `in_year` puts it in, so each id lands
    in exactly the list for its year; an id in a hidden account, or not the rule's, in none.
    """
    if not ids:
        return {}
    facts = await tracker_facts.get(session, household_id)
    year = extract("year", T.effective_date)
    stmt = select(year, T.id).where(
        *_rule_conditions(household_id, facts), T.rule_id == rule_id, T.id.in_(list(ids))
    )
    out: dict[int, list[uuid.UUID]] = {}
    for y, tid in (await session.execute(stmt)).all():
        out.setdefault(int(y), []).append(tid)
    return out


async def rule_year_listed(
    session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID, year: int
) -> int:
    """The total of the rule's list for `year`: what `GET /transactions?rule_id=&year=` lists
    (`_conditions` of that very filter), whatever save put each entry there."""
    facts = await tracker_facts.get(session, household_id)
    return await _count(
        session, _conditions(TxFilter(household_id, rule_id=rule_id, year=year), facts)
    )


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _search(q: str) -> ColumnElement[bool]:
    needle = f"%{_escape_like(q.strip())}%"
    return or_(
        T.counterparty_name.ilike(needle, escape="\\"),
        T.remittance_information.ilike(needle, escape="\\"),
    )


def tracker_scope(tracker_id: uuid.UUID, facts: TrackerFacts) -> ColumnElement[bool]:
    """Everything a tracker's page lists: its categories' entries, whatever the account, and
    every entry on its own accounts."""
    categories = sorted(c for c, t in facts.category_tracker.items() if t == tracker_id)
    accounts = sorted(a for a, t in facts.account_tracker.items() if t == tracker_id)
    terms = [
        *([T.category_id.in_(categories)] if categories else []),
        *([T.account_id.in_(accounts)] if accounts else []),
    ]
    return or_(*terms) if terms else false()


def _reporting_year(year: int) -> ColumnElement[bool]:
    return and_(REPORTING_MONTH >= date(year, 1, 1), REPORTING_MONTH <= date(year, 12, 31))


def _conditions(f: TxFilter, facts: TrackerFacts) -> list[ColumnElement[bool]]:
    if f.tracker_id is not None:
        tc = [T.household_id == f.household_id, tracker_scope(f.tracker_id, facts)]
        if f.reporting_year is not None:
            # A year lists dated entries only: one without a date has no counts-in month.
            tc.extend([_reporting_year(f.reporting_year), T.date_known.is_(True)])
        if f.category_id is not None:
            tc.append(T.category_id == f.category_id)
        if f.no_category:
            own_accounts = sorted(a for a, t in facts.account_tracker.items() if t == f.tracker_id)
            tc.append(
                and_(T.account_id.in_(own_accounts), T.classification.is_(None))
                if own_accounts
                else false()
            )
        if f.account_id is not None:
            tc.append(T.account_id == f.account_id)
        if f.q and f.q.strip():
            tc.append(_search(f.q))
        return tc
    if f.rule_id is not None and f.year is not None:
        # The Rules tab's count link: the very conditions `rule_usage` counts with.
        c: list[ColumnElement[bool]] = [
            *rule_year_conditions(f.household_id, f.year, facts),
            T.rule_id == f.rule_id,
        ]
    else:
        c = [T.household_id == f.household_id, in_expenses(f.household_id, facts)]
        if f.year is not None:
            c.append(in_year(f.year))
        if f.rule_id is not None:
            c.append(T.rule_id == f.rule_id)
    if f.date_from is not None:
        c.append(T.effective_date >= f.date_from)
    if f.date_to is not None:
        c.append(T.effective_date <= f.date_to)
    if f.month is not None:
        last = date(f.month.year, f.month.month, monthrange(f.month.year, f.month.month)[1])
        counts_here = REPORTING_MONTH == f.month
        c.append(
            or_(counts_here, and_(T.effective_date >= f.month, T.effective_date <= last))
            if f.include_booked_elsewhere
            else counts_here
        )
    if f.view == "triage":
        c.append(expenses_unsorted(facts))
    elif f.view == "rule":
        c.append(T.triage_source.in_(("rule", "transfer_match")))
    if f.category_id is not None:
        # Everything a category's total sums, so the list a total links to is that set.
        categories, own = _counted_under([f.category_id], facts)
        match = (
            T.category_id == f.category_id
            if len(categories) == 1
            else T.category_id.in_(categories)
        )
        c.append(match if own is None else or_(match, own))
    if f.account_id is not None:
        c.append(T.account_id == f.account_id)
    if f.q and f.q.strip():
        c.append(_search(f.q))
    return c


async def _count(session: AsyncSession, conds: Sequence[ColumnElement[bool]]) -> int:
    return int(
        (await session.execute(select(func.count()).select_from(T).where(*conds))).scalar_one()
    )


async def list_transactions(
    session: AsyncSession,
    f: TxFilter,
    *,
    oldest_first: bool = False,
    older_than: Position | None = None,
    newer_than: Position | None = None,
    limit: int = 100,
) -> TxPage:
    """One page, newest first unless `oldest_first`, positioned by (effective_date, id)
    rather than by offset.

    Keyset positions are why sorting the rows on page 1 does not shift page 2: the next page
    starts after a row, not after a count of rows that may since have left the filter.
    `older_than` / `newer_than` are positions in time, whichever way the list runs: newest
    first, the next page is older than the last row; oldest first, it is newer.

    A tracker's list puts its entries without a date after every dated one in both orders
    (`_tracker_page`); Expenses never holds one, and keeps the plain (effective_date, id) key.
    """
    conds = _conditions(f, await tracker_facts.get(session, f.household_id))
    if f.tracker_id is not None:
        return await _tracker_page(
            session,
            conds,
            oldest_first=oldest_first,
            older_than=older_than,
            newer_than=newer_than,
            limit=limit,
        )
    q = _select().where(*conds)
    asc = (T.effective_date.asc(), T.id.asc())
    desc = (T.effective_date.desc(), T.id.desc())
    if newer_than is not None:
        q = q.where(_KEY > (newer_than.effective_date, newer_than.id)).order_by(*asc)
        reverse = not oldest_first
    elif older_than is not None:
        q = q.where(_KEY < (older_than.effective_date, older_than.id)).order_by(*desc)
        reverse = oldest_first
    else:
        q = q.order_by(*(asc if oldest_first else desc))
        reverse = False
    result = list((await session.execute(q.limit(limit))).all())
    if reverse:
        result.reverse()
    rows = [_row(t, name) for t, name in result]
    total = await _count(session, conds)
    if not rows:
        return TxPage([], total, 0, False, False)
    first = (rows[0].position.effective_date, rows[0].position.id)
    before = _KEY < first if oldest_first else _KEY > first
    start = await _count(session, [*conds, before])
    return TxPage(rows, total, start, start > 0, start + len(rows) < total)


def _after(pos: Position, *, oldest_first: bool) -> ColumnElement[bool]:
    """Rows after `pos` in a tracker list's order: dated rows by (effective_date, id), newest
    or oldest first, then the rows without a date in that same order."""
    key = (pos.effective_date, pos.id)
    same = _KEY > key if oldest_first else _KEY < key
    if pos.dated:
        return or_(T.date_known.is_(False), and_(T.date_known.is_(True), same))
    return and_(T.date_known.is_(False), same)


def _before(pos: Position, *, oldest_first: bool) -> ColumnElement[bool]:
    """Rows before `pos` in a tracker list's order (the mirror of `_after`)."""
    key = (pos.effective_date, pos.id)
    same = _KEY < key if oldest_first else _KEY > key
    if pos.dated:
        return and_(T.date_known.is_(True), same)
    return or_(T.date_known.is_(True), and_(T.date_known.is_(False), same))


async def _tracker_page(
    session: AsyncSession,
    conds: Sequence[ColumnElement[bool]],
    *,
    oldest_first: bool,
    older_than: Position | None,
    newer_than: Position | None,
    limit: int,
) -> TxPage:
    """`list_transactions` for a tracker's list, keyed on (dated, effective_date, id): dated
    entries first in both orders, then those without a date (by their stored day, in the
    list's direction). A cursor's "older"/"newer" is read as after/before in that order."""
    asc = (T.effective_date.asc(), T.id.asc())
    desc = (T.effective_date.desc(), T.id.desc())
    # The list's order, and its mirror for a page read backwards from a cursor.
    forward = (T.date_known.desc(), *(asc if oldest_first else desc))
    backward = (T.date_known.asc(), *(desc if oldest_first else asc))
    q = _select().where(*conds)
    # Newest first, the next page is older; oldest first, it is newer.
    after = older_than if not oldest_first else newer_than
    before = newer_than if not oldest_first else older_than
    if after is not None:
        q = q.where(_after(after, oldest_first=oldest_first)).order_by(*forward)
        reverse = False
    elif before is not None:
        q = q.where(_before(before, oldest_first=oldest_first)).order_by(*backward)
        reverse = True
    else:
        q = q.order_by(*forward)
        reverse = False
    result = list((await session.execute(q.limit(limit))).all())
    if reverse:
        result.reverse()
    rows = [_row(t, name) for t, name in result]
    total = await _count(session, conds)
    if not rows:
        return TxPage([], total, 0, False, False)
    start = await _count(session, [*conds, _before(rows[0].position, oldest_first=oldest_first)])
    return TxPage(rows, total, start, start > 0, start + len(rows) < total)


async def count_views(
    session: AsyncSession, household_id: uuid.UUID, month: date | None
) -> dict[str, int]:
    facts = await tracker_facts.get(session, household_id)
    conds = _conditions(TxFilter(household_id, month=month, include_booked_elsewhere=False), facts)
    triage, rule, total = (
        await session.execute(
            select(
                func.count().filter(expenses_unsorted(facts)),
                func.count().filter(T.triage_source.in_(("rule", "transfer_match"))),
                func.count(),
            ).where(*conds)
        )
    ).one()
    return {"triage": int(triage), "rule": int(rule), "all": int(total)}


async def latest_unsorted_date(session: AsyncSession, household_id: uuid.UUID) -> date | None:
    facts = await tracker_facts.get(session, household_id)
    value: date | None = (
        await session.execute(
            select(func.max(REPORTING_MONTH)).where(
                T.household_id == household_id,
                in_expenses(household_id, facts),
                expenses_unsorted(facts),
            )
        )
    ).scalar_one()
    return value


async def _rows(session: AsyncSession, *conds: ColumnElement[bool]) -> list[TxRow]:
    stmt = _select().where(*conds).order_by(T.effective_date.desc(), T.id.desc())
    return [_row(t, name) for t, name in (await session.execute(stmt)).all()]


async def rows_by_ids(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> list[TxRow]:
    if not ids:
        return []
    return await _rows(session, T.household_id == household_id, T.id.in_(list(ids)))


async def booked_rows(
    session: AsyncSession, household_id: uuid.UUID, date_from: date, date_to: date
) -> list[TxRow]:
    return await _rows(
        session,
        T.household_id == household_id,
        T.status == "booked",
        T.date_known.is_(True),
        T.effective_date >= date_from,
        T.effective_date <= date_to,
    )


async def month_money_out(
    session: AsyncSession, household_id: uuid.UUID, month: date
) -> list[TxRow]:
    """Booked money out that counts in `month` (a first day), in Expenses' scope, newest
    first."""
    facts = await tracker_facts.get(session, household_id)
    return await _rows(
        session,
        T.household_id == household_id,
        in_expenses(household_id, facts),
        REPORTING_MONTH == month,
        T.status == "booked",
        T.amount < 0,
    )


async def rule_candidates(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    ids: Sequence[uuid.UUID] | None = None,
    include_rule_id: uuid.UUID | None = None,
    take_amount: tuple[Decimal, str] | None = None,
) -> list[TxRow]:
    """Booked rows a rule may (re)decide: unsorted ones, plus those `include_rule_id` sorted,
    plus (`take_amount`) rows another rule sorted alone that have exactly that amount and
    currency.

    Manual choices and transfer pairings are never candidates, which is how "rules never
    overwrite a manual choice" is enforced in one place. A person's pick among a rule's
    suggested categories (`suggested_rule_id` set) is a choice too, so it is never taken.
    """
    owned: ColumnElement[bool] = (
        and_(T.rule_id == include_rule_id, T.triage_source == "rule")
        if include_rule_id is not None
        else false()
    )
    taken: ColumnElement[bool] = (
        and_(
            T.triage_source == "rule",
            T.suggested_rule_id.is_(None),
            T.amount == take_amount[0],
            T.currency == take_amount[1],
        )
        if take_amount is not None
        else false()
    )
    conds: list[ColumnElement[bool]] = [
        T.household_id == household_id,
        T.status == "booked",
        or_(T.classification.is_(None), owned, taken),
    ]
    if ids is not None:
        if not ids:
            return []
        conds.append(T.id.in_(list(ids)))
    return await _rows(session, *conds)


async def outgoing_rows(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_ids: Sequence[uuid.UUID],
    date_from: date,
    date_to: date,
    currency: str,
) -> list[TxRow]:
    """Booked money out of some accounts between two dates (inclusive); a dateless entry never."""
    if not account_ids:
        return []
    return await _rows(
        session,
        T.household_id == household_id,
        T.status == "booked",
        T.amount < 0,
        T.currency == currency,
        T.date_known.is_(True),
        T.account_id.in_(list(account_ids)),
        T.effective_date >= date_from,
        T.effective_date <= date_to,
    )


async def mark_plan_transfer(
    session: AsyncSession, household_id: uuid.UUID, tx_id: uuid.UUID
) -> bool:
    """A plan line matched this entry: sort it as a transfer unless someone sorted it first.

    True when the entry is now (or already was) a transfer with no peer, which is what a
    line to an account tracked by hand may take. Re-checked under the lock: a categorised
    or excluded entry, or one paired since, is left alone and the line stays to do.
    """
    rows, _ = await _lock(session, household_id, [tx_id])
    t = rows[0]
    if t.status != "booked":
        return False
    if t.classification is None:
        t.classification = "transfer"
        t.category_id = None
        t.triage_source = "plan"
        t.rule_id = None
        t.suggested_rule_id = None
        t.transfer_peer_id = None
        t.triaged_at = datetime.now(UTC)
        _drop_rule_month(t)
        await session.flush()
        return True
    return t.classification == "transfer" and t.transfer_peer_id is None


async def release_plan_transfers(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> None:
    """Plan lines let go of these entries: what the plan sorted goes back to unsorted.

    A person's or a rule's outcome, and a pair, are left as they are.
    """
    if not ids:
        return
    rows, _ = await _lock(session, household_id, ids)
    for t in rows:
        if t.triage_source == "plan":
            _clear(t)
    await session.flush()


async def transfer_candidates(
    session: AsyncSession, household_id: uuid.UUID, row: TxRow, *, days: int
) -> list[TxRow]:
    """Booked rows that could be the other side of `row` moving between own accounts.

    A dateless entry neither has candidates nor is one.
    """
    if not row.date_known:
        return []
    distance: Any = func.abs(T.effective_date - row.effective_date)
    stmt = (
        _select()
        .where(
            T.household_id == household_id,
            T.status == "booked",
            T.date_known.is_(True),
            T.id != row.id,
            T.account_id != row.account_id,
            T.currency == row.currency,
            T.amount == -row.amount,
            T.effective_date >= row.effective_date - timedelta(days=days),
            T.effective_date <= row.effective_date + timedelta(days=days),
            or_(
                T.classification.is_(None),
                and_(T.classification == "transfer", T.transfer_peer_id.is_(None)),
            ),
        )
        .order_by(distance, T.id)
    )
    return [_row(t, name) for t, name in (await session.execute(stmt)).all()]


Classification = Literal["categorised", "transfer", "excluded"]
Source = Literal["manual", "rule", "transfer_match", "plan"]


class PendingTransaction(Conflict):
    def __init__(self) -> None:
        super().__init__("Pending entries can be sorted once they are booked")


class MonthOutOfReach(AppError):  # noqa: N818 - named like PendingTransaction
    """An undo's month the entry could never have been set to count in (422)."""

    status, type, title = 422, "unprocessable", "Unprocessable"


@dataclass(frozen=True)
class Snapshot:
    id: uuid.UUID
    classification: str | None
    category_id: uuid.UUID | None
    triage_source: str | None
    rule_id: uuid.UUID | None
    suggested_rule_id: uuid.UUID | None
    transfer_peer_id: uuid.UUID | None
    # Defaults: the undo request's snapshot schema gains these fields later than the service.
    counts_in_month: date | None = None
    counts_in_source: str | None = None


@dataclass(frozen=True)
class RuleState:
    id: uuid.UUID
    classification: Classification | None
    category_id: uuid.UUID | None
    rule_id: uuid.UUID | None
    suggested_rule_id: uuid.UUID | None


def _snap(t: BankTransaction) -> Snapshot:
    return Snapshot(
        t.id,
        t.classification,
        t.category_id,
        t.triage_source,
        t.rule_id,
        t.suggested_rule_id,
        t.transfer_peer_id,
        t.counts_in_month,
        t.counts_in_source,
    )


def _drop_rule_month(t: BankTransaction) -> None:
    """A rule's month goes with the rule's decision; a person's month stays."""
    if t.counts_in_source == "rule":
        t.counts_in_month = None
        t.counts_in_source = None


def _clear(t: BankTransaction) -> None:
    t.classification = None
    t.category_id = None
    t.triage_source = None
    t.rule_id = None
    t.transfer_peer_id = None
    t.triaged_at = None
    _drop_rule_month(t)


async def _lock(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> tuple[list[BankTransaction], dict[uuid.UUID, BankTransaction]]:
    """Lock the rows in `ids` and the far side of any pair they belong to.

    Both are taken in one statement ordered by id, so two writes on opposite sides of a pair
    queue behind each other instead of deadlocking. `populate_existing` overwrites any ORM
    object the session already holds with the locked row; without it a stale in-memory copy
    would be returned and every check made "under the lock" would read the old state.

    Returns the batch in request order (de-duplicated) and every locked row by id. If a pair
    changed between the unlocked peer read and the lock, the set is widened and locked again.
    """
    unique = list(dict.fromkeys(ids))
    wanted = set(unique) | set(
        (
            await session.execute(
                select(T.transfer_peer_id).where(
                    T.household_id == household_id,
                    T.id.in_(unique),
                    T.transfer_peer_id.is_not(None),
                )
            )
        ).scalars()
    )
    while True:
        locked = {
            t.id: t
            for t in (
                await session.execute(
                    select(T)
                    .where(T.household_id == household_id, T.id.in_(wanted))
                    .order_by(T.id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            ).scalars()
        }
        if any(i not in locked for i in unique):
            raise NotFound("Transaction not found")
        peers = {p for i in unique if (p := locked[i].transfer_peer_id) is not None}
        if peers <= wanted:
            return [locked[i] for i in unique], locked
        wanted |= peers


async def _load(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> list[BankTransaction]:
    return (await _lock(session, household_id, ids))[0]


def _release_peers(
    rows: Sequence[BankTransaction],
    locked: dict[uuid.UUID, BankTransaction],
    snaps: list[Snapshot],
) -> None:
    """Unsort the far side of any pair being changed, recording its prior state for undo."""
    in_batch = {r.id for r in rows}
    for t in rows:
        peer_id = t.transfer_peer_id
        if peer_id is None or peer_id in in_batch:
            continue
        peer = locked.get(peer_id)
        if peer is not None and peer.transfer_peer_id == t.id:
            snaps.append(_snap(peer))
            _clear(peer)


async def set_outcome(
    session: AsyncSession,
    household_id: uuid.UUID,
    ids: Sequence[uuid.UUID],
    *,
    classification: Classification,
    category_id: uuid.UUID | None = None,
    source: Source = "manual",
    rule_id: uuid.UUID | None = None,
) -> list[Snapshot]:
    rows, locked = await _lock(session, household_id, ids)
    if any(t.status != "booked" for t in rows):
        raise PendingTransaction()
    snaps = [_snap(t) for t in rows]
    _release_peers(rows, locked, snaps)
    moment = datetime.now(UTC)
    for t in rows:
        t.classification = classification
        t.category_id = category_id if classification == "categorised" else None
        t.triage_source = source
        t.rule_id = rule_id
        t.suggested_rule_id = None
        t.transfer_peer_id = None
        t.triaged_at = moment
        _drop_rule_month(t)
    await session.flush()
    return snaps


async def foreign_categorised_ids(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    allowed: Callable[[uuid.UUID], bool],
) -> list[uuid.UUID]:
    """The account's categorised entries whose category `allowed` refuses (a tracker taking
    the account over keeps only its own categories)."""
    rows = await session.execute(
        select(T.id, T.category_id).where(
            T.household_id == household_id,
            T.account_id == account_id,
            T.classification == "categorised",
            T.category_id.is_not(None),
        )
    )
    return [id_ for id_, cid in rows.all() if cid is not None and not allowed(cid)]


async def count_dateless_untracked(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    category_ids: Collection[uuid.UUID],
) -> int:
    """How many of the account's entries without a date are in none of `category_ids` (no
    category counts as none): freed from their tracker, they would belong to no tracker."""
    elsewhere: ColumnElement[bool] = T.category_id.is_(None)
    if category_ids:
        elsewhere = or_(elsewhere, T.category_id.not_in(list(category_ids)))
    return int(
        (
            await session.execute(
                select(func.count())
                .select_from(T)
                .where(
                    T.household_id == household_id,
                    T.account_id == account_id,
                    T.date_known.is_(False),
                    elsewhere,
                )
            )
        ).scalar_one()
    )


async def dateless_counts(
    session: AsyncSession, household_id: uuid.UUID
) -> list[tuple[uuid.UUID, uuid.UUID | None, int]]:
    """The household's entries without a date, counted per (account, category)."""
    rows = await session.execute(
        select(T.account_id, T.category_id, func.count())
        .where(T.household_id == household_id, T.date_known.is_(False))
        .group_by(T.account_id, T.category_id)
    )
    return [(a, c, int(n)) for a, c, n in rows.all()]


async def count_category(
    session: AsyncSession, household_id: uuid.UUID, category_id: uuid.UUID
) -> int:
    """How many entries (any status) sit in the category."""
    return int(
        (
            await session.execute(
                select(func.count())
                .select_from(T)
                .where(T.household_id == household_id, T.category_id == category_id)
            )
        ).scalar_one()
    )


async def move_category(
    session: AsyncSession, household_id: uuid.UUID, from_id: uuid.UUID, to_id: uuid.UUID
) -> int:
    """Put every entry of one category into another, nothing else about them touched
    (triage source, counts-in month and rule months stay). Returns how many moved."""
    res = typing.cast(
        CursorResult[Any],
        await session.execute(
            update(T)
            .where(T.household_id == household_id, T.category_id == from_id)
            .values(category_id=to_id)
        ),
    )
    await session.flush()
    return int(res.rowcount or 0)


async def clear_outcome(
    session: AsyncSession, household_id: uuid.UUID, ids: Sequence[uuid.UUID]
) -> list[Snapshot]:
    rows, locked = await _lock(session, household_id, ids)
    snaps = [_snap(t) for t in rows]
    _release_peers(rows, locked, snaps)
    for t in rows:
        _clear(t)
    await session.flush()
    return snaps


def _open_to_pairing(t: BankTransaction) -> bool:
    """Unsorted, or a transfer with no peer; a dateless entry is never open to pairing."""
    return t.date_known and (
        t.classification is None or (t.classification == "transfer" and t.transfer_peer_id is None)
    )


async def pair_transfer(
    session: AsyncSession,
    household_id: uuid.UUID,
    a_id: uuid.UUID,
    b_id: uuid.UUID,
    *,
    source: Source,
) -> list[Snapshot]:
    """Pair two rows as one transfer, releasing whatever either was paired with before.

    An automatic pairing (`transfer_match`) decided on rows it read without a lock. It goes
    ahead only if both sides are still unsorted, or still a transfer with no peer; if anyone
    sorted either side in between, it writes nothing and returns no snapshots.
    """
    rows, locked = await _lock(session, household_id, [a_id, b_id])
    if any(t.status != "booked" for t in rows):
        raise PendingTransaction()
    if source == "transfer_match" and not all(_open_to_pairing(t) for t in rows):
        return []
    snaps = [_snap(t) for t in rows]
    _release_peers(rows, locked, snaps)
    a, b = rows
    moment = datetime.now(UTC)
    for t, peer in ((a, b), (b, a)):
        t.classification = "transfer"
        t.category_id = None
        t.triage_source = source
        t.rule_id = None
        t.suggested_rule_id = None
        t.transfer_peer_id = peer.id
        t.triaged_at = moment
        _drop_rule_month(t)
    await session.flush()
    return snaps


async def restore(
    session: AsyncSession,
    household_id: uuid.UUID,
    snapshots: Sequence[Snapshot],
    *,
    valid_rule_ids: set[uuid.UUID],
) -> None:
    """Put rows back exactly as an earlier write found them (undo).

    A rule deleted in between restores as a manual choice; a peer that no longer exists is
    dropped, as is any peer not restored alongside it with a reciprocal pointer. A row paired
    since with a row outside the batch releases that row. Only booked rows can be restored.
    The caller validates categories; snapshots are validated for internal
    consistency by the request schema, so the table's check constraints cannot fire here.
    """
    rows, locked = await _lock(session, household_id, [s.id for s in snapshots])
    if any(t.status != "booked" for t in rows):
        raise PendingTransaction()
    _check_restored_months(rows, snapshots, date.today())
    # A row paired since the snapshot (with a row this undo does not restore) must not leave
    # that row pointing at it.
    _release_peers(rows, locked, [])
    by_id = {t.id: t for t in rows}
    # A pairing survives only when both sides are restored with reciprocal pointers.
    pointers = {s_.id: s_.transfer_peer_id for s_ in snapshots}
    moment = datetime.now(UTC)
    for s in snapshots:
        t = by_id[s.id]
        rule_ok = s.rule_id is not None and s.rule_id in valid_rule_ids
        t.classification = s.classification
        t.category_id = s.category_id
        t.rule_id = s.rule_id if rule_ok else None
        t.triage_source = "manual" if s.triage_source == "rule" and not rule_ok else s.triage_source
        t.suggested_rule_id = s.suggested_rule_id if s.suggested_rule_id in valid_rule_ids else None
        t.transfer_peer_id = (
            s.transfer_peer_id
            if s.transfer_peer_id is not None and pointers.get(s.transfer_peer_id) == s.id
            else None
        )
        t.triaged_at = moment if s.classification is not None else None
        if not t.date_known:
            continue  # no month to count in: a snapshot's month never lands on it
        month_rule_ok = s.counts_in_source != "rule" or rule_ok
        t.counts_in_month = s.counts_in_month
        t.counts_in_source = (
            s.counts_in_source if month_rule_ok or s.counts_in_source is None else "manual"
        )
    await session.flush()


def _check_restored_months(
    rows: Sequence[BankTransaction], snapshots: Sequence[Snapshot], today: date
) -> None:
    """The client carries an undo back: a month it puts back must be one the entry could hold,
    within MAX_MONTH_SHIFT of its booked month (where set_month and a rule's shift keep it),
    and a person's own month never one still to come (set_month refuses those; a rule's next
    month may be) unless it is no later than the entry's own booked month (an entry dated
    ahead already counts there)."""
    by_id = {t.id: t for t in rows}
    this_month = today.replace(day=1)
    for s in snapshots:
        t = by_id.get(s.id)
        if t is None or not t.date_known or s.counts_in_month is None:
            continue
        booked = t.effective_date.replace(day=1)
        target = s.counts_in_month
        if abs((target.year - booked.year) * 12 + target.month - booked.month) > MAX_MONTH_SHIFT:
            raise MonthOutOfReach("Choose a month within a year of when it was booked")
        if s.counts_in_source == "manual" and target > max(this_month, booked):
            raise MonthOutOfReach("An entry can't count in a month that hasn't started")


async def write_rule_states(
    session: AsyncSession, household_id: uuid.UUID, states: Sequence[RuleState]
) -> None:
    if not states:
        return
    rows = {t.id: t for t in await _load(session, household_id, [s.id for s in states])}
    moment = datetime.now(UTC)
    for s in states:
        t = rows[s.id]
        if t.classification is not None and t.triage_source != "rule":
            continue  # a manual choice or a pairing landed in between: leave it
        if s.classification is None:
            _clear(t)
        else:
            t.classification = s.classification
            t.category_id = s.category_id if s.classification == "categorised" else None
            t.triage_source = "rule"
            t.rule_id = s.rule_id
            t.transfer_peer_id = None
            t.triaged_at = moment
        t.suggested_rule_id = s.suggested_rule_id
    await session.flush()


async def set_counts_in_month(
    session: AsyncSession, household_id: uuid.UUID, tx_id: uuid.UUID, month: date | None
) -> Snapshot:
    """A person's month for one entry, or None to go back to the booked (or rule's) month."""
    rows, _ = await _lock(session, household_id, [tx_id])
    t = rows[0]
    if t.status != "booked":
        raise PendingTransaction()
    snap = _snap(t)
    t.counts_in_month = month
    t.counts_in_source = "manual" if month is not None else None
    await session.flush()
    return snap


async def write_rule_months(
    session: AsyncSession,
    household_id: uuid.UUID,
    months: Sequence[tuple[uuid.UUID, date | None]],
) -> None:
    """Write rule-sourced months, leaving a person's month and rows no rule sorts alone."""
    if not months:
        return
    rows = {t.id: t for t in await _load(session, household_id, [i for i, _ in months])}
    for tx_id, month in months:
        t = rows[tx_id]
        # An entry without a date has no month to count in.
        if t.counts_in_source == "manual" or t.triage_source != "rule" or not t.date_known:
            continue
        t.counts_in_month = month
        t.counts_in_source = "rule" if month is not None else None
    await session.flush()


async def adopt_into_rule(
    session: AsyncSession,
    household_id: uuid.UUID,
    rule_id: uuid.UUID,
    ids: Sequence[uuid.UUID],
    *,
    classification: Classification,
    category_id: uuid.UUID | None,
) -> list[uuid.UUID]:
    """Hand-sorted booked rows whose outcome the rule shares become the rule's.

    Re-checked under the lock: a row someone re-sorted since is left alone. A paired
    transfer and a row with a person's month are left alone.
    """
    if not ids:
        return []
    rows, _ = await _lock(session, household_id, ids)
    changed: list[uuid.UUID] = []
    for t in rows:
        if (
            t.status == "booked"
            and t.triage_source == "manual"
            and t.transfer_peer_id is None
            and t.counts_in_source != "manual"
            and t.classification == classification
            and (classification != "categorised" or t.category_id == category_id)
        ):
            t.triage_source = "rule"
            t.rule_id = rule_id
            changed.append(t.id)
    await session.flush()
    return changed


@dataclass(frozen=True)
class ManualFields:
    """What a person typed for an entry they added by hand. `effective_date` None: no date (a
    Total-so-far tracker's entry); the row then stores a day of its own (see `create_manual`,
    `update_manual`) with `date_known` false."""

    effective_date: date | None
    amount: Decimal
    description: str


@dataclass(frozen=True)
class ManualRecord:
    """A deleted manual entry, whole enough to put it back under its own id."""

    id: uuid.UUID
    account_id: uuid.UUID
    fields: ManualFields
    # The row's effective_date: its date, or the day stored for an entry without one.
    stored_day: date


class NotManual(Conflict):
    def __init__(self) -> None:
        super().__init__(
            "Only entries added by hand can be changed or deleted; "
            "entries from your bank stay as the bank sent them"
        )


# How far from its booked month a person may make an entry count (expenses' set_month).
MAX_MONTH_SHIFT = 12


def _months_apart(a: date, b: date) -> int:
    return abs((a.year - b.year) * 12 + a.month - b.month)


async def create_manual(
    session: AsyncSession,
    household_id: uuid.UUID,
    account_id: uuid.UUID,
    fields: ManualFields,
    *,
    entry_id: uuid.UUID | None = None,
    now: datetime | None = None,
    undated_day: date | None = None,
) -> uuid.UUID:
    """Store an entry a person added by hand: booked on its date, in the account's currency.

    An entry without a date (`fields.effective_date` None) is stored on `undated_day` (the day
    it was added, or the day it had before a delete) with `date_known` false.

    Its dedupe key is its own, never a bank's identifier or digest, and `source = 'manual'`
    keeps every sync from refreshing, matching or sweeping it. `entry_id` puts a deleted entry
    back under the id its undo snapshots name. Two undos racing for that id end with one
    entry and a Conflict for the other: the insert runs in its own savepoint, so the loser's
    session stays usable and the database error (whose parameters carry the description and
    amount) never surfaces.
    """
    account = await session.get(Account, account_id)
    if account is None or account.household_id != household_id:
        raise NotFound("Account not found")
    if account.archived_at is not None:
        raise Conflict("This account is archived; restore it to add entries to it")
    if account.kind == "exchange":
        # Its cash and coins come from the exchange; it has no entries (Ruling 112).
        name = account.provider_name or "The exchange"
        raise Conflict(f"{name}'s entries come from {name}")
    if is_wallet(account):
        # It holds coins, never money: they are recorded on Investments.
        raise Conflict("A crypto wallet has no entries: record its coins on Investments")
    if entry_id is not None and await session.get(T, entry_id) is not None:
        raise Conflict("This entry is already back")
    day = fields.effective_date if fields.effective_date is not None else undated_day
    if day is None:
        raise ValueError("An entry without a date needs the day it is stored on")
    extra: dict[str, Any] = {"id": entry_id} if entry_id is not None else {}
    row = BankTransaction(
        household_id=household_id,
        account_id=account.id,
        dedupe_key=f"manual:{uuid.uuid4()}",
        amount=fields.amount,
        currency=account.currency,
        status="booked",
        booking_date=day,
        effective_date=day,
        date_known=fields.effective_date is not None,
        counterparty_name=fields.description,
        raw={},
        last_seen_at=now or datetime.now(UTC),
        source="manual",
        **extra,
    )
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
    except IntegrityError as exc:
        raise Conflict("This entry is already back") from exc
    return row.id


async def update_manual(
    session: AsyncSession, household_id: uuid.UUID, tx_id: uuid.UUID, fields: ManualFields
) -> tuple[ManualFields, list[Snapshot]]:
    """Change what a person typed for an entry they added by hand.

    An outcome a rule, the transfer matcher, the plan's checklist or a pair chose rested on the
    old text, amount or date. It is cleared (a pair releases its other side) so the caller can
    decide the entry again, and the snapshots say how to put it back. A person's own outcome
    stays, and so does their month unless the new date is more than MAX_MONTH_SHIFT months
    from it (the bound a person's month is set within): the entry then counts in its booked
    month again, and the snapshot holds the month for undo.

    Taking the date away (`fields.effective_date` None) keeps the row on the day it was added
    (`created_at`'s date; an entry already without one keeps its stored day) and drops its month,
    which the snapshot holds. `before.effective_date` is None for an entry that had no date.
    """
    rows, locked = await _lock(session, household_id, [tx_id])
    t = rows[0]
    if t.source != "manual":
        raise NotManual()
    before = ManualFields(
        t.effective_date if t.date_known else None, t.amount, t.counterparty_name or ""
    )
    snaps: list[Snapshot] = []
    automatic = t.transfer_peer_id is not None or t.triage_source in (
        "rule",
        "transfer_match",
        "plan",
    )
    redecide = before != fields and automatic
    dateless = fields.effective_date is None
    month_too_far = (
        fields.effective_date is not None
        and fields.effective_date != before.effective_date
        and t.counts_in_source == "manual"
        and t.counts_in_month is not None
        and _months_apart(t.counts_in_month, fields.effective_date) > MAX_MONTH_SHIFT
    )
    drop_month = month_too_far or (dateless and t.counts_in_month is not None)
    if redecide or drop_month:
        snaps.append(_snap(t))
    if redecide:
        _release_peers([t], locked, snaps)
        _clear(t)
    if drop_month:
        t.counts_in_month = None
        t.counts_in_source = None
    if fields.effective_date is not None:
        day = fields.effective_date
    elif t.date_known:
        day = t.created_at.date()
    else:
        day = t.effective_date
    t.effective_date = day
    t.booking_date = day
    t.date_known = not dateless
    t.amount = fields.amount
    t.counterparty_name = fields.description
    await session.flush()
    return before, snaps


async def delete_manual(
    session: AsyncSession, household_id: uuid.UUID, tx_id: uuid.UUID
) -> tuple[ManualRecord, list[Snapshot]]:
    """Delete an entry a person added by hand, releasing the other side of its pair.

    Returns the entry, and the snapshots (its own first) that `create_manual(entry_id=...)`
    then `restore` need to put everything back.
    """
    rows, locked = await _lock(session, household_id, [tx_id])
    t = rows[0]
    if t.source != "manual":
        raise NotManual()
    record = ManualRecord(
        t.id,
        t.account_id,
        ManualFields(
            t.effective_date if t.date_known else None, t.amount, t.counterparty_name or ""
        ),
        t.effective_date,
    )
    snaps = [_snap(t)]
    _release_peers([t], locked, snaps)
    await session.delete(t)
    await session.flush()
    return record, snaps


async def rule_owned_rows(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    rule_id: uuid.UUID | None = None,
    ids: Sequence[uuid.UUID] | None = None,
) -> list[TxRow]:
    """Booked rows a rule sorted, optionally narrowed to one rule and/or some ids."""
    conds: list[ColumnElement[bool]] = [
        T.household_id == household_id,
        T.status == "booked",
        T.triage_source == "rule",
        T.rule_id.is_not(None),
    ]
    if rule_id is not None:
        conds.append(T.rule_id == rule_id)
    if ids is not None:
        if not ids:
            return []
        conds.append(T.id.in_(list(ids)))
    return await _rows(session, *conds)


async def attribute_to_rules(
    session: AsyncSession, household_id: uuid.UUID, pairs: Sequence[tuple[uuid.UUID, uuid.UUID]]
) -> None:
    """Mark just-categorised rows as set by the rule that suggested their category.

    The suggestion stays recorded: it is what tells a pick among a rule's options apart from
    a row the rule sorted alone, which re-deciding the rule must not confuse.
    """
    for tx_id, rule_id in pairs:
        await session.execute(
            update(T)
            .where(
                T.household_id == household_id,
                T.id == tx_id,
                T.classification == "categorised",
                T.triage_source == "manual",
            )
            .values(triage_source="rule", rule_id=rule_id, suggested_rule_id=rule_id)
            .execution_options(synchronize_session=False)
        )
        # The bulk update bypasses the identity map; a row already loaded must be re-read.
        loaded = await session.get(T, tx_id)
        if loaded is not None:
            session.expire(loaded)
    await session.flush()


async def detach_rule(
    session: AsyncSession, household_id: uuid.UUID, rule_id: uuid.UUID, *, release: bool = False
) -> None:
    """Before a rule is deleted: what it sorted stays sorted, now owned by the household.

    `release` also lets go of the rule, as its deletion would: for a rule that stays but
    must no longer count what it sorted (a bill whose link is undone).
    """
    # First: the triage_source update below clears the rule link this where clause needs.
    await session.execute(
        update(T)
        .where(T.household_id == household_id, T.rule_id == rule_id, T.counts_in_source == "rule")
        .values(counts_in_source="manual")
        .execution_options(synchronize_session=False)
    )
    await session.execute(
        update(T)
        .where(T.household_id == household_id, T.rule_id == rule_id, T.triage_source == "rule")
        .values(triage_source="manual")
        .execution_options(synchronize_session=False)
    )
    if release:
        await session.execute(
            update(T)
            .where(T.household_id == household_id, T.rule_id == rule_id)
            .values(rule_id=None)
            .execution_options(synchronize_session=False)
        )
        await session.execute(
            update(T)
            .where(T.household_id == household_id, T.suggested_rule_id == rule_id)
            .values(suggested_rule_id=None)
            .execution_options(synchronize_session=False)
        )
    await session.flush()


@dataclass(frozen=True)
class CategoryTotal:
    month: date
    category_id: uuid.UUID
    total: Decimal


@dataclass(frozen=True)
class MonthStats:
    booked: int
    sorted: int
    unsorted: int
    unsorted_out_total: Decimal
    pending_count: int
    pending_total: Decimal
    other_currency: int


def _reporting_in(
    household_id: uuid.UUID, date_from: date, date_to: date, facts: TrackerFacts
) -> list[ColumnElement[bool]]:
    return [
        T.household_id == household_id,
        in_expenses(household_id, facts),
        REPORTING_MONTH >= date_from.replace(day=1),
        REPORTING_MONTH <= date_to,
    ]


def _totalled(facts: TrackerFacts) -> ColumnElement[bool]:
    """Booked entries a category total sums, whatever their currency: categorised ones
    outside an uncounted tracker side, and own-account uncategorised ones of a counted side."""
    categorised: ColumnElement[bool] = T.classification == "categorised"
    if facts.uncounted:
        categorised = and_(categorised, T.category_id.not_in(sorted(facts.uncounted)))
    own = _own_sides(facts, lambda _target: True)
    return categorised if own is None else or_(categorised, own)


async def category_totals(
    session: AsyncSession, household_id: uuid.UUID, date_from: date, date_to: date, currency: str
) -> list[CategoryTotal]:
    """Signed booked totals per (counts-in month, household category), in `currency`.

    Household categories only: an uncounted tracker side's categories are left out, a
    counted side's are summed into the household category it counts in, and so are the
    uncategorised entries on a tracker's own accounts that count on that side.
    """
    facts = await tracker_facts.get(session, household_id)
    month = REPORTING_MONTH.label("month")
    stmt = (
        select(month, T.category_id, func.sum(T.amount))
        .where(
            *_reporting_in(household_id, date_from, date_to, facts),
            T.status == "booked",
            T.classification == "categorised",
            T.currency == currency,
        )
        .group_by(month, T.category_id)
        .order_by(month, T.category_id)
    )
    totals = [
        CategoryTotal(m, cid, Decimal(total))
        for m, cid, total in (await session.execute(stmt)).all()
        if cid is not None
    ]
    if facts.empty:
        return totals
    sums: dict[tuple[date, uuid.UUID], Decimal] = {}
    for t in totals:
        if t.category_id in facts.uncounted:
            continue
        key = (t.month, facts.rollup.get(t.category_id, t.category_id))
        sums[key] = sums.get(key, Decimal("0")) + t.total
    own = _own_sides(facts, lambda _target: True)
    if own is not None:
        positive = (T.amount > 0).label("positive")
        own_stmt = (
            select(month, T.account_id, positive, func.sum(T.amount))
            .where(
                T.household_id == household_id,
                REPORTING_MONTH >= date_from.replace(day=1),
                REPORTING_MONTH <= date_to,
                own,
                T.currency == currency,
            )
            .group_by(month, T.account_id, positive)
        )
        for m, account_id, is_positive, total in (await session.execute(own_stmt)).all():
            side = facts.own_counted[account_id]
            target = side.positive_to if is_positive else side.negative_to
            if target is not None:
                sums[(m, target)] = sums.get((m, target), Decimal("0")) + Decimal(total)
    return [CategoryTotal(m, cid, total) for (m, cid), total in sorted(sums.items())]


@dataclass(frozen=True)
class TrackerSum:
    # An entry without a date has no month: `month` is then its stored day's, which only
    # groups it (never chart it).
    month: date
    category_id: uuid.UUID | None
    positive: bool
    total: Decimal
    dated: bool = True


@dataclass(frozen=True)
class TrackerStats:
    pending_total: Decimal
    other_currency: int
    years: list[int]
    first_month: date | None
    last_month: date | None
    # The listed entries without a date (All time only; a year holds none).
    undated: int = 0
    # `other_currency` per (category, sign): the uncategorised ones under None.
    other_currency_by: Mapping[tuple[uuid.UUID | None, bool], int] = field(default_factory=dict)


def _tracker_counted(
    category_ids: Collection[uuid.UUID], account_ids: Collection[uuid.UUID]
) -> ColumnElement[bool]:
    """Booked entries that count in a tracker: in its categories, or uncategorised on its own
    accounts. Transfers and excluded entries carry no category and no null classification."""
    own = and_(T.account_id.in_(sorted(account_ids)), T.classification.is_(None))
    if not category_ids:
        return and_(T.status == "booked", own)
    return and_(
        T.status == "booked",
        or_(and_(T.classification == "categorised", T.category_id.in_(sorted(category_ids))), own),
    )


async def tracker_sums(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    category_ids: Collection[uuid.UUID],
    account_ids: Collection[uuid.UUID],
    currency: str,
    year: int | None,
) -> list[TrackerSum]:
    """Signed booked sums per (counts-in month, category, sign, dated) of what counts in a
    tracker, in `currency`; the uncategorised ones (category None) come from `account_ids`
    only. A year holds dated entries only; All time also those without a date."""
    month = REPORTING_MONTH.label("month")
    positive = (T.amount > 0).label("positive")
    stmt = (
        select(month, T.category_id, positive, T.date_known, func.sum(T.amount))
        .where(
            T.household_id == household_id,
            _tracker_counted(category_ids, account_ids),
            T.currency == currency,
            *_tracker_period(year),
        )
        .group_by(month, T.category_id, positive, T.date_known)
        .order_by(month)
    )
    return [
        TrackerSum(m, cid, bool(pos), Decimal(total), bool(dated))
        for m, cid, pos, dated, total in (await session.execute(stmt)).all()
    ]


def _tracker_period(year: int | None) -> list[ColumnElement[bool]]:
    """A tracker's period: a counts-in year (dated entries only), or All time (None)."""
    return [] if year is None else [_reporting_year(year), T.date_known.is_(True)]


async def tracker_stats(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    category_ids: Collection[uuid.UUID],
    account_ids: Collection[uuid.UUID],
    currency: str,
    year: int | None,
) -> TrackerStats:
    """What sits beside a tracker's totals: its pending entries' sum, the booked counted
    entries in other currencies (in all and per category and sign) and the entries without a
    date (all within `year`: a year holds none of those), and, over every period, the
    counts-in years of every dated entry its page lists and the first and last month of the
    dated ones that count."""
    listed = or_(
        T.category_id.in_(sorted(category_ids)) if category_ids else false(),
        T.account_id.in_(sorted(account_ids)) if account_ids else false(),
    )
    counted = _tracker_counted(category_ids, account_ids)
    in_period = _tracker_period(year)
    zero = Decimal("0")
    pending, undated = (
        await session.execute(
            select(
                func.coalesce(
                    func.sum(T.amount).filter(and_(T.status == "pending", T.currency == currency)),
                    zero,
                ),
                func.count().filter(T.date_known.is_(False)),
            ).where(T.household_id == household_id, listed, *in_period)
        )
    ).one()
    positive = (T.amount > 0).label("positive")
    other_by = {
        (cid, bool(pos)): int(n)
        for cid, pos, n in (
            await session.execute(
                select(T.category_id, positive, func.count())
                .where(T.household_id == household_id, counted, T.currency != currency, *in_period)
                .group_by(T.category_id, positive)
            )
        ).all()
    }
    year_expr = extract("year", REPORTING_MONTH)
    years = [
        int(y)
        for (y,) in (
            await session.execute(
                select(year_expr)
                .where(T.household_id == household_id, listed, T.date_known.is_(True))
                .distinct()
                .order_by(year_expr)
            )
        ).all()
    ]
    first, last = (
        await session.execute(
            select(func.min(REPORTING_MONTH), func.max(REPORTING_MONTH)).where(
                T.household_id == household_id, counted, T.date_known.is_(True)
            )
        )
    ).one()
    return TrackerStats(
        Decimal(pending), sum(other_by.values()), years, first, last, int(undated), other_by
    )


async def booked_counts_by_month(
    session: AsyncSession, household_id: uuid.UUID, date_from: date, date_to: date
) -> dict[date, int]:
    """Booked entries per counts-in month: `month_stats(...).booked`, for every month at once."""
    facts = await tracker_facts.get(session, household_id)
    month = REPORTING_MONTH.label("month")
    stmt = (
        select(month, func.count())
        .where(*_reporting_in(household_id, date_from, date_to, facts), T.status == "booked")
        .group_by(month)
    )
    return {m: int(n) for m, n in (await session.execute(stmt)).all()}


async def first_reporting_month(
    session: AsyncSession, household_id: uuid.UUID, category_ids: Collection[uuid.UUID]
) -> date | None:
    """The earliest counts-in month with a booked entry counted under these categories.

    Same conditions as `category_totals` (Expenses' scope, tracker categories rolling into
    these and own-account entries counting under them), any currency.
    """
    if not category_ids:
        return None
    facts = await tracker_facts.get(session, household_id)
    categories, own = _counted_under(list(category_ids), facts)
    in_categories = [T.classification == "categorised", T.category_id.in_(categories)]
    stmt = select(func.min(REPORTING_MONTH)).where(
        T.household_id == household_id,
        in_expenses(household_id, facts),
        T.status == "booked",
        *(in_categories if own is None else [or_(and_(*in_categories), own)]),
    )
    return (await session.execute(stmt)).scalar_one()


async def month_stats(
    session: AsyncSession, household_id: uuid.UUID, date_from: date, date_to: date, currency: str
) -> MonthStats:
    facts = await tracker_facts.get(session, household_id)
    booked = T.status == "booked"
    unsorted = expenses_unsorted(facts)
    zero = Decimal("0")
    row = (
        await session.execute(
            select(
                func.count().filter(booked),
                func.count().filter(and_(booked, _decided(facts))),
                func.count().filter(unsorted),
                func.coalesce(
                    func.sum(T.amount).filter(and_(unsorted, T.amount < 0, T.currency == currency)),
                    zero,
                ),
                func.count().filter(T.status == "pending"),
                func.coalesce(
                    func.sum(T.amount).filter(and_(T.status == "pending", T.currency == currency)),
                    zero,
                ),
                func.count().filter(and_(booked, _totalled(facts), T.currency != currency)),
            ).where(*_reporting_in(household_id, date_from, date_to, facts))
        )
    ).one()
    return MonthStats(
        booked=int(row[0]),
        sorted=int(row[1]),
        unsorted=int(row[2]),
        # Negating a zero sum would serialise as "-0".
        unsorted_out_total=-Decimal(row[3]) if row[3] else Decimal("0"),
        pending_count=int(row[4]),
        pending_total=Decimal(row[5]),
        other_currency=int(row[6]),
    )


async def sorted_counts_by_month(
    session: AsyncSession, household_id: uuid.UUID, year: int
) -> dict[int, int]:
    facts = await tracker_facts.get(session, household_id)
    month = extract("month", REPORTING_MONTH).label("m")
    stmt = (
        select(month, func.count())
        .where(
            *_reporting_in(household_id, date(year, 1, 1), date(year, 12, 31), facts),
            T.status == "booked",
            _decided(facts),
        )
        .group_by(month)
    )
    return {int(m): int(n) for m, n in (await session.execute(stmt)).all()}


async def transaction_counts_by_month(
    session: AsyncSession, household_id: uuid.UUID, year: int
) -> dict[int, int]:
    """Every stored transaction, any status, by month of the year it is booked in.

    Booked month (`effective_date`), not the counts-in month: this measures the bank data an
    import of that month replaces, and `delete_in_months` deletes by `effective_date`.
    A dateless entry is no bank data and is not counted.
    """
    month = extract("month", T.effective_date).label("m")
    stmt = (
        select(month, func.count())
        .where(
            T.household_id == household_id,
            T.date_known.is_(True),
            T.effective_date >= date(year, 1, 1),
            T.effective_date <= date(year, 12, 31),
        )
        .group_by(month)
    )
    return {int(m): int(n) for m, n in (await session.execute(stmt)).all()}


async def delete_in_months(
    session: AsyncSession, household_id: uuid.UUID, months: Sequence[date]
) -> int:
    """Delete every transaction dated in `months` (first days); returns how many went.

    The far side of a transfer whose other half goes is released (unsorted), not left
    claiming a pair with nothing on the other end. A dateless entry stays.
    """
    if not months:
        return 0
    spans = [
        and_(
            T.effective_date >= m,
            T.effective_date <= date(m.year, m.month, monthrange(m.year, m.month)[1]),
        )
        for m in months
    ]
    return await _delete_releasing_peers(
        session, and_(T.household_id == household_id, T.date_known.is_(True), or_(*spans))
    )


async def delete_for_account(
    session: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID
) -> int:
    """Delete every transaction of one account; returns how many went.

    As with `delete_in_months`, an entry in another account paired with one of these is
    released (unsorted) rather than left a transfer with nothing on the other end.
    """
    return await _delete_releasing_peers(
        session, and_(T.household_id == household_id, T.account_id == account_id)
    )


async def account_counts(
    session: AsyncSession, household_id: uuid.UUID, account_ids: Sequence[uuid.UUID]
) -> tuple[int, int]:
    """For a set of accounts deleted together: (their transactions, entries in OTHER accounts
    paired with one of them). A pair inside the set goes whole and is not counted."""
    ids = list(account_ids)
    if not ids:
        return 0, 0
    own = (
        await session.execute(
            select(func.count()).where(T.household_id == household_id, T.account_id.in_(ids))
        )
    ).scalar_one()
    mine = aliased(T)
    paired = (
        await session.execute(
            select(func.count())
            .select_from(T)
            .join(mine, mine.id == T.transfer_peer_id)
            .where(
                T.household_id == household_id,
                T.account_id.not_in(ids),
                mine.account_id.in_(ids),
            )
        )
    ).scalar_one()
    return int(own), int(paired)


async def _delete_releasing_peers(session: AsyncSession, doomed: ColumnElement[bool]) -> int:
    """Delete the rows matching `doomed`, first releasing the far side of any pair it splits.

    Two set statements, never a list of ids: an account or a month can hold more rows than
    asyncpg's 32,767 bind parameters. Both lock what they touch, as the row-by-row version
    did. The release is `_clear` in SQL: a rule's month goes with the rule's decision, a
    person's month stays.
    """
    # Lock the doomed rows first. A concurrent `pair_transfer` (the sync's pairing hook) then
    # waits for this transaction and finds them gone, instead of pairing an outside entry
    # with one of them between the release below and the delete.
    await session.execute(select(T.id).where(doomed).with_for_update())
    gone = select(T.id).where(doomed).scalar_subquery()
    await session.execute(
        update(T)
        .where(T.transfer_peer_id.in_(gone), T.id.not_in(gone))
        .values(
            classification=None,
            category_id=None,
            triage_source=None,
            rule_id=None,
            transfer_peer_id=None,
            triaged_at=None,
            counts_in_month=case((T.counts_in_source == "rule", None), else_=T.counts_in_month),
            counts_in_source=case((T.counts_in_source == "rule", None), else_=T.counts_in_source),
        )
        .execution_options(synchronize_session="fetch")
    )
    result = await session.execute(
        delete(T).where(doomed).execution_options(synchronize_session="fetch")
    )
    return int(typing.cast(CursorResult[Any], result).rowcount)


async def rule_usage(
    session: AsyncSession, household_id: uuid.UUID, year: int
) -> dict[uuid.UUID, tuple[int, date]]:
    """Per rule: how many entries it matched in `year`, and the latest one's effective date."""
    facts = await tracker_facts.get(session, household_id)
    stmt = (
        select(T.rule_id, func.count(), func.max(T.effective_date))
        .where(*rule_year_conditions(household_id, year, facts))
        .group_by(T.rule_id)
    )
    return {rid: (int(n), last) for rid, n, last in (await session.execute(stmt)).all() if rid}


async def rule_month_totals(
    session: AsyncSession,
    household_id: uuid.UUID,
    rule_ids: Sequence[uuid.UUID],
    date_from: date,
    date_to: date,
    currency: str,
    *,
    by: Literal["reporting", "booked"],
) -> dict[tuple[uuid.UUID, date], Decimal]:
    """Signed sums of the booked entries each rule sorted, per month (first days, inclusive).

    `reporting` groups by the month an entry counts in, `booked` by the month it was booked.
    A dateless entry adds nothing.
    """
    if not rule_ids:
        return {}
    expr = REPORTING_MONTH if by == "reporting" else BOOKED_MONTH
    month = expr.label("month")
    stmt = (
        select(T.rule_id, month, func.sum(T.amount))
        .where(
            T.household_id == household_id,
            T.status == "booked",
            T.rule_id.in_(list(rule_ids)),
            T.currency == currency,
            T.date_known.is_(True),
            expr >= date_from,
            expr <= date_to,
        )
        .group_by(T.rule_id, month)
    )
    return {
        (rid, m): Decimal(total)
        for rid, m, total in (await session.execute(stmt)).all()
        if rid is not None
    }
