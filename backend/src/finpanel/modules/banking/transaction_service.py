"""Banking's query and write surface for transactions, used by modules/expenses.

Deliberately generic: it knows the triage columns exist but not what a rule is, which
categories are income, or how totals are presented. That meaning lives in modules/expenses,
which reaches this table only through these functions.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import ColumnElement, Select, and_, false, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account, BankTransaction

View = Literal["triage", "rule", "all"]
T = BankTransaction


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


@dataclass(frozen=True)
class Position:
    effective_date: date
    id: uuid.UUID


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

    @property
    def position(self) -> Position:
        return Position(self.effective_date, self.id)


@dataclass(frozen=True)
class TxPage:
    rows: list[TxRow]
    total: int
    start_index: int
    has_newer: bool
    has_older: bool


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
    )


def _select() -> Select[tuple[BankTransaction, str]]:
    return select(T, Account.display_name).join(Account, Account.id == T.account_id)


_UNSORTED = and_(T.classification.is_(None), T.status == "booked")
_KEY = tuple_(T.effective_date, T.id)


def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _conditions(f: TxFilter) -> list[ColumnElement[bool]]:
    c: list[ColumnElement[bool]] = [T.household_id == f.household_id]
    if f.date_from is not None:
        c.append(T.effective_date >= f.date_from)
    if f.date_to is not None:
        c.append(T.effective_date <= f.date_to)
    if f.view == "triage":
        c.append(_UNSORTED)
    elif f.view == "rule":
        c.append(T.triage_source.in_(("rule", "transfer_match")))
    if f.category_id is not None:
        c.append(T.category_id == f.category_id)
    if f.account_id is not None:
        c.append(T.account_id == f.account_id)
    if f.rule_id is not None:
        c.append(T.rule_id == f.rule_id)
    if f.q and f.q.strip():
        needle = f"%{_escape_like(f.q.strip())}%"
        c.append(
            or_(
                T.counterparty_name.ilike(needle, escape="\\"),
                T.remittance_information.ilike(needle, escape="\\"),
            )
        )
    return c


async def _count(session: AsyncSession, conds: Sequence[ColumnElement[bool]]) -> int:
    return int(
        (await session.execute(select(func.count()).select_from(T).where(*conds))).scalar_one()
    )


async def list_transactions(
    session: AsyncSession,
    f: TxFilter,
    *,
    older_than: Position | None = None,
    newer_than: Position | None = None,
    limit: int = 100,
) -> TxPage:
    """One page, newest first, positioned by (effective_date, id) rather than by offset.

    Keyset positions are why sorting the rows on page 1 does not shift page 2: the next page
    starts after a row, not after a count of rows that may since have left the filter.
    """
    conds = _conditions(f)
    q = _select().where(*conds)
    if newer_than is not None:
        stmt = (
            q.where(_KEY > (newer_than.effective_date, newer_than.id))
            .order_by(T.effective_date.asc(), T.id.asc())
            .limit(limit)
        )
        result = list(reversed((await session.execute(stmt)).all()))
    else:
        if older_than is not None:
            q = q.where(_KEY < (older_than.effective_date, older_than.id))
        stmt = q.order_by(T.effective_date.desc(), T.id.desc()).limit(limit)
        result = list((await session.execute(stmt)).all())
    rows = [_row(t, name) for t, name in result]
    total = await _count(session, conds)
    if not rows:
        return TxPage([], total, 0, False, False)
    first = rows[0].position
    start = await _count(session, [*conds, _KEY > (first.effective_date, first.id)])
    return TxPage(rows, total, start, start > 0, start + len(rows) < total)


async def count_views(
    session: AsyncSession, household_id: uuid.UUID, date_from: date | None, date_to: date | None
) -> dict[str, int]:
    conds = _conditions(TxFilter(household_id, date_from, date_to))
    triage, rule, total = (
        await session.execute(
            select(
                func.count().filter(_UNSORTED),
                func.count().filter(T.triage_source.in_(("rule", "transfer_match"))),
                func.count(),
            ).where(*conds)
        )
    ).one()
    return {"triage": int(triage), "rule": int(rule), "all": int(total)}


async def latest_unsorted_date(session: AsyncSession, household_id: uuid.UUID) -> date | None:
    value: date | None = (
        await session.execute(
            select(func.max(T.effective_date)).where(T.household_id == household_id, _UNSORTED)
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
        T.effective_date >= date_from,
        T.effective_date <= date_to,
    )


async def rule_candidates(
    session: AsyncSession,
    household_id: uuid.UUID,
    *,
    ids: Sequence[uuid.UUID] | None = None,
    include_rule_id: uuid.UUID | None = None,
) -> list[TxRow]:
    """Booked rows a rule may (re)decide: unsorted ones, plus those `include_rule_id` sorted.

    Manual choices and transfer pairings are never candidates, which is how "rules never
    overwrite a manual choice" is enforced in one place.
    """
    owned: ColumnElement[bool] = (
        and_(T.rule_id == include_rule_id, T.triage_source == "rule")
        if include_rule_id is not None
        else false()
    )
    conds: list[ColumnElement[bool]] = [
        T.household_id == household_id,
        T.status == "booked",
        or_(T.classification.is_(None), owned),
    ]
    if ids is not None:
        if not ids:
            return []
        conds.append(T.id.in_(list(ids)))
    return await _rows(session, *conds)


async def transfer_candidates(
    session: AsyncSession, household_id: uuid.UUID, row: TxRow, *, days: int
) -> list[TxRow]:
    """Booked rows that could be the other side of `row` moving between own accounts."""
    distance: Any = func.abs(T.effective_date - row.effective_date)
    stmt = (
        _select()
        .where(
            T.household_id == household_id,
            T.status == "booked",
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
