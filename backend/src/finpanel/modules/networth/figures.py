"""What the household is worth: today, at each month end, and the history between.

Cash is every balance of the household's own accounts (never a child's), broker and exchange
cash included. Investments are its own holdings as investments values them. Things owned and
debts are valued from their dated history, so a forgotten car added later changes every past
point it belongs to. A closed month keeps the cash and investments its close froze; nothing of
net worth is frozen with it.

Everything is in the base currency, at the ECB rate of the day being valued (or the newest
within a week). An amount whose currency has no rate is left out and named, never counted 1:1.
"""

from __future__ import annotations

import uuid
from calendar import monthrange
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import service as investments
from finpanel.modules.networth.models import OWNED_KINDS, NetWorthItem
from finpanel.modules.networth.service import items_with_values
from finpanel.modules.plan import service as plan

PLACES = Decimal("0.0001")
ZERO = Decimal(0)


@dataclass(frozen=True)
class LeftOut:
    """An account or item left out of a figure: its currency has no rate."""

    name: str
    currency: str


@dataclass(frozen=True)
class Figures:
    day: date
    currency: str
    # The month end's cash and investments are what its close froze.
    closed: bool
    cash: Decimal
    investments: Decimal
    owned_liquid: Decimal
    owned_other: Decimal
    owed: Decimal
    left_out: tuple[LeftOut, ...]

    @property
    def liquid(self) -> Decimal:
        return self.cash + self.investments + self.owned_liquid

    @property
    def total(self) -> Decimal:
        return self.liquid + self.owned_other - self.owed


@dataclass(frozen=True)
class Summary:
    today: Figures
    since_month_end: Figures | None
    since_year_end: Figures | None
    # Anything to show: a balance, a holding's value or an item.
    has_data: bool


@dataclass(frozen=True)
class _Reads:
    """What every point reads, read once per request."""

    currency: str
    items: list[tuple[NetWorthItem, list[tuple[date, Decimal]]]]
    closed: dict[date, list[plan.ClosedBalance]]
    frozen: dict[date, tuple[Decimal, str]]
    own: set[uuid.UUID]
    names: dict[uuid.UUID, str]
    # The first month with a point; None when there are no balances and no investments.
    start: date | None


async def _reads(session: AsyncSession, household_id: uuid.UUID) -> _Reads:
    firsts = [
        d
        for d in (
            await banking.first_balance_day(session, household_id),
            await investments.first_snapshot_day(session, household_id),
        )
        if d is not None
    ]
    return _Reads(
        currency=(await household_service.require_household(session)).base_currency,
        items=await items_with_values(session, household_id),
        closed=await plan.closed_balances(session, household_id),
        frozen=await investments.month_close_values(session, household_id),
        own=await banking.household_account_ids(session, household_id),
        names=await banking.account_names(session, household_id),
        # Its last day is on or after the first data: items dated earlier don't pull it back.
        start=min(firsts).replace(day=1) if firsts else None,
    )


def _last_day(month: date) -> date:
    return month.replace(day=monthrange(month.year, month.month)[1])


def _add_months(month: date, n: int) -> date:
    index = month.year * 12 + month.month - 1 + n
    return date(index // 12, index % 12 + 1, 1)


class _Sum:
    """Adds amounts in the base currency, one rate read per currency, naming what has none."""

    def __init__(self, session: AsyncSession, day: date, currency: str) -> None:
        self.session = session
        self.day = day
        self.currency = currency
        self.rates: dict[str, Decimal | None] = {}
        self.left_out: list[LeftOut] = []

    async def base(self, name: str, amount: Decimal, currency: str) -> Decimal | None:
        if currency not in self.rates:
            self.rates[currency] = await investments.rate(
                self.session, self.day, currency, self.currency
            )
        rate = self.rates[currency]
        if rate is None:
            self.left_out.append(LeftOut(name, currency))
            return None
        return amount * rate

    async def total(self, rows: list[tuple[str, Decimal, str]]) -> Decimal:
        out = ZERO
        for name, amount, currency in rows:
            converted = await self.base(name, amount, currency)
            if converted is not None:
                out += converted
        return out


def _value_on(values: list[tuple[date, Decimal]], day: date) -> Decimal | None:
    """The newest value on or before `day` (values oldest first); None before the first."""
    found: Decimal | None = None
    for when, amount in values:
        if when > day:
            break
        found = amount
    return found


async def _figures(
    session: AsyncSession,
    reads: _Reads,
    day: date,
    *,
    closed: bool,
    cash: list[tuple[str, Decimal, str]],
    invested: tuple[Decimal, str],
) -> Figures:
    """`cash` is (name, amount, currency) per account; `invested` the holdings' value and its
    currency (a close's frozen figure keeps the currency it was frozen in)."""
    s = _Sum(session, day, reads.currency)
    cash_total = await s.total(cash)
    invested_total = await s.total([("Investments", *invested)])
    owned_liquid = owned_other = owed = ZERO
    for item, values in reads.items:
        value = _value_on(values, day)
        if value is None:
            continue
        converted = await s.base(item.name, value, item.currency)
        if converted is None:
            continue
        if item.kind not in OWNED_KINDS:
            owed += converted
        elif item.liquid:
            owned_liquid += converted
        else:
            owned_other += converted
    return Figures(
        day=day,
        currency=reads.currency,
        closed=closed,
        cash=cash_total.quantize(PLACES),
        investments=invested_total.quantize(PLACES),
        owned_liquid=owned_liquid.quantize(PLACES),
        owned_other=owned_other.quantize(PLACES),
        owed=owed.quantize(PLACES),
        left_out=tuple(s.left_out),
    )


async def _today(
    session: AsyncSession, household_id: uuid.UUID, reads: _Reads
) -> tuple[Figures, bool]:
    """Today's figures, and whether any account has a balance."""
    day = investments.today()
    balances = await banking.household_balances_now(session, household_id)
    f = await _figures(
        session,
        reads,
        day,
        closed=False,
        cash=[(b.name, b.amount, b.currency) for b in balances],
        invested=(
            await investments.household_value(session, household_id, day, live=True),
            reads.currency,
        ),
    )
    return f, bool(balances)


async def _month_end(
    session: AsyncSession, household_id: uuid.UUID, reads: _Reads, month: date
) -> Figures:
    month = month.replace(day=1)
    day = _last_day(month)
    frozen_cash = reads.closed.get(month)
    if frozen_cash is not None:
        cash = [
            (reads.names.get(b.account_id, ""), b.amount, b.currency)
            for b in frozen_cash
            if b.account_id in reads.own
        ]
    else:
        cash = [
            (reads.names.get(b.account_id, ""), b.amount, b.currency)
            for b in await banking.balances_as_of(session, household_id, day, household_only=True)
        ]
    # A month closed before investments existed froze no value: value that day instead.
    invested = reads.frozen.get(month) or (
        await investments.household_value(session, household_id, day, live=False),
        reads.currency,
    )
    return await _figures(
        session,
        reads,
        day,
        closed=frozen_cash is not None,
        cash=cash,
        invested=invested,
    )


def _last_month() -> date:
    return _add_months(investments.today(), -1)


async def _bases(
    session: AsyncSession, household_id: uuid.UUID, reads: _Reads
) -> tuple[Figures | None, Figures | None]:
    if reads.start is None:
        return None, None
    last = _last_month()
    year_end = date(investments.today().year - 1, 12, 1)
    out: list[Figures | None] = []
    for month in (last, year_end):
        out.append(
            await _month_end(session, household_id, reads, month) if month >= reads.start else None
        )
    return out[0], out[1]


async def today_figures(session: AsyncSession, household_id: uuid.UUID) -> Figures:
    """Today's figures: the newest balances and holdings' latest prices."""
    return (await _today(session, household_id, await _reads(session, household_id)))[0]


async def month_end_figures(session: AsyncSession, household_id: uuid.UUID, month: date) -> Figures:
    """The figures at the end of `month`: a closed month's frozen cash and investments, or the
    day's balances and valuation."""
    return await _month_end(session, household_id, await _reads(session, household_id), month)


async def history(session: AsyncSession, household_id: uuid.UUID) -> list[Figures]:
    """One point per month end from the first with balances or investments through last
    month, then today. Nothing without balances or investments: items alone draw no line."""
    reads = await _reads(session, household_id)
    if reads.start is None:
        return []
    points: list[Figures] = []
    month, last = reads.start, _last_month()
    while month <= last:
        points.append(await _month_end(session, household_id, reads, month))
        month = _add_months(month, 1)
    points.append((await _today(session, household_id, reads))[0])
    return points


async def change_bases(
    session: AsyncSession, household_id: uuid.UUID
) -> tuple[Figures | None, Figures | None]:
    """The points today is compared with: last month's end, and 31 December of last year.
    Each is None when it falls before the history starts."""
    return await _bases(session, household_id, await _reads(session, household_id))


async def summary(session: AsyncSession, household_id: uuid.UUID) -> Summary:
    """Today's figures with both bases, read once."""
    reads = await _reads(session, household_id)
    today, any_balance = await _today(session, household_id, reads)
    month_base, year_base = await _bases(session, household_id, reads)
    return Summary(
        today=today,
        since_month_end=month_base,
        since_year_end=year_base,
        has_data=any_balance or today.investments != 0 or any(values for _, values in reads.items),
    )
