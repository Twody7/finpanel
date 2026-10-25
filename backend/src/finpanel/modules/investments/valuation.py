"""What the holdings are worth: on a day and per owner, the daily snapshots, the change over
the last 30 days and since January, a closed month's frozen figure, and the backfill.

Investments means the holdings only: broker cash is cash, and never in these figures.

- **Owner.** None is the household; a child's id is that child. An account a child owns makes
  everything in it the child's; in the household's own accounts each entry's owner decides.
  A Kraken holding counts for whoever owns its account.
- **Value.** Units at the end of the day times the newest price on or before it, converted at
  that day's ECB rate. A stale price still counts at its last value. A listing never priced by
  that day (or whose price has no rate to convert it) is left out and counted in `missing`:
  never as a silent zero.
- **Added.** Per instrument and owner, the change in units over the day times that day's price:
  a move between two accounts of one owner adds nothing. A snapshot's `added` also counts a
  line entering or leaving its day's totals (a first price, a rate gone), so that day's value
  change minus added is what the market did.
- **Change.** "Last 30 days" and "Since January" compare like with like (Ruling 42): only the
  lines priced on both the base day and today, and only the ledger's units moved in between,
  at their days' prices. A line with no price on the base day is left out, and counted
  (`Change.left_out`) when it has one today: a coin whose history arrived late is never money
  added. One with no price today is left out uncounted: the Worth's ⓘ names it. The snapshots
  say which days can be the base; the figures are worked out from the ledger, prices and rates.
- **Snapshots** keep a day's figures per owner (`valuation_snapshot`); a month close keeps the
  household's last-day value apart (`investment_month_close`). Only a recompute re-freezes
  it (a ledger change's, a rates catch-up's, or the daily run's redo of a failed one), from a
  day on or before its last day (`refreeze_from`), valued at the prices then stored; a price
  correction alone, the plain daily run and the backfill never touch it. The frozen figure is
  the plan's month close only: the change figures never read it.
"""

from __future__ import annotations

import bisect
import logging
import uuid
from collections import defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import ColumnElement, and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import fx, prices
from finpanel.modules.investments.models import (
    FxRate,
    Holding,
    Instrument,
    InvestmentMonthClose,
    LedgerEntry,
    Price,
    ValuationSnapshot,
)
from finpanel.modules.investments.pricing.alphavantage import COMPACT_DAYS
from finpanel.modules.investments.pricing.coingecko import MAX_HISTORY_DAYS
from finpanel.modules.investments.pricing.provider import PriceError
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.jobs import service as jobs_service

log = logging.getLogger("finpanel.investments")

Owner = uuid.UUID | None

JOB_NAME = "investments.snapshot"
ZERO = Decimal(0)
MONEY = Decimal("0.0001")
PERCENT = Decimal("0.01")
# How far back a recompute or the daily catch-up goes at most.
MAX_DAYS = 366
# "Last 30 days" compares today with the snapshot of this many days before.
RECENT_DAYS = timedelta(days=30)
# History is fetched from a week before the day it is needed for: a close on or before a day
# that fell on a weekend or a market holiday.
HISTORY_MARGIN = timedelta(days=7)


def today() -> date:
    """Days are UTC days, as prices' are. Tests patch this."""
    return datetime.now(UTC).date()


@dataclass(frozen=True)
class HoldingScope:
    """A holding whose units count for an owner."""

    holding_id: uuid.UUID
    account_id: uuid.UUID
    instrument_id: uuid.UUID
    kind: str
    # manual: units from the ledger; exchange: units from Kraken.
    source: str
    # True: all of the holding's units count (the owner's own account). False: only the
    # owner's entries (the household's account).
    whole: bool


@dataclass(frozen=True)
class DayValue:
    value: Decimal
    by_kind: dict[str, Decimal]
    added: Decimal
    # Listings held that day and left out: never priced by then, or no rate to convert.
    missing: int
    currency: str


@dataclass(frozen=True)
class Change:
    # The day compared with: the base's last day, or the first snapshot after it.
    base_day: date
    change: Decimal
    # The market's part (change less added) in percent of the base plus added, to 2 places;
    # None when those come to nothing (`market_pct`).
    pct: Decimal | None
    # What units bought or brought in added since the base day, at the prices of their days.
    added: Decimal
    # Holdings held on the base day with no price (or rate) on it but priced today: left out of
    # this change, of its added and of its %, at both ends (Ruling 42). One with no price today
    # is left out too, uncounted: the Worth's ⓘ names it.
    left_out: int = 0


@dataclass(frozen=True)
class Variation:
    last_30_days: Change | None
    since_year: Change | None


# Who counts


def owner_of(account_owner: Owner, entry_owner: Owner) -> Owner:
    """Whose an entry is: the child who owns its account, else the entry's own owner. Ask
    `counts_in` first: another child's entry in a child's account is nobody's."""
    return account_owner if account_owner is not None else entry_owner


def counts_in(account_owner: Owner, entry_owner: Owner) -> bool:
    """Whether an entry counts at all in its account. In an account in a child's name, only
    the account's entries do: those with no owner of their own, or that child's. Another
    child's, from before the account changed hands, count for nobody (giving the account away
    is refused while they hold units, so they net to nothing)."""
    return account_owner is None or entry_owner is None or entry_owner == account_owner


async def scope(session: AsyncSession, household_id: uuid.UUID, owner: Owner) -> list[HoldingScope]:
    """The holdings whose units count for `owner`.

    The household: its own entries (no child) in accounts no child owns. A child: their
    entries in the household's accounts, and everything in accounts they own. A Kraken holding
    counts for its account's owner.
    """
    owners = await banking.account_owners(session, household_id)
    if not owners:
        return []
    rows = await session.execute(
        select(Holding, Instrument.kind)
        .join(Instrument, Instrument.id == Holding.instrument_id)
        .where(Instrument.household_id == household_id, Holding.account_id.in_(owners))
        .order_by(Holding.created_at, Holding.id)
    )
    found: list[HoldingScope] = []
    for holding, kind in rows.tuples():
        account_owner = owners[holding.account_id]
        if account_owner == owner and (owner is not None or holding.source == "exchange"):
            whole = True
        elif account_owner is None and holding.source == "manual":
            whole = False
        else:
            continue
        found.append(
            HoldingScope(
                holding.id, holding.account_id, holding.instrument_id, kind, holding.source, whole
            )
        )
    return found


async def exchange_units(
    session: AsyncSession, holding_ids: Sequence[uuid.UUID], day: date
) -> dict[uuid.UUID, Decimal]:
    """Units each Kraken holding held at the end of `day`. A seam: Kraken holdings are not
    written yet, so until they are a Kraken holding holds nothing."""
    return {}


class _Units:
    """Units per instrument at the end of any day, from the owner's ledger entries."""

    def __init__(self, rows: Iterable[tuple[uuid.UUID, date, Decimal]]) -> None:
        deltas: dict[uuid.UUID, dict[date, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
        for instrument_id, day, units in rows:
            deltas[instrument_id][day] += units
        self._days: dict[uuid.UUID, list[date]] = {}
        self._totals: dict[uuid.UUID, list[Decimal]] = {}
        self._deltas: dict[uuid.UUID, list[Decimal]] = {}
        for instrument_id, by_day in deltas.items():
            days = sorted(by_day)
            running, totals = ZERO, []
            for day in days:
                running += by_day[day]
                totals.append(running)
            self._days[instrument_id], self._totals[instrument_id] = days, totals
            self._deltas[instrument_id] = [by_day[day] for day in days]

    def on(self, day: date) -> dict[uuid.UUID, Decimal]:
        held: dict[uuid.UUID, Decimal] = {}
        for instrument_id, days in self._days.items():
            i = bisect.bisect_right(days, day)
            if i:
                held[instrument_id] = self._totals[instrument_id][i - 1]
        return held

    def flows(
        self, instrument_id: uuid.UUID, after: date, until: date
    ) -> list[tuple[date, Decimal]]:
        """The instrument's net change in units on each day after `after`, up to `until`."""
        days = self._days.get(instrument_id, [])
        lo, hi = bisect.bisect_right(days, after), bisect.bisect_right(days, until)
        deltas = self._deltas.get(instrument_id, [])
        return [(days[i], deltas[i]) for i in range(lo, hi) if deltas[i] != 0]


def _counted(scopes: Sequence[HoldingScope], owner: Owner) -> ColumnElement[bool] | None:
    """The ledger entries that count for `owner` in these holdings: in a holding the owner has
    whole (their own account), the account's entries (no owner of their own, or theirs: never
    another child's, `counts_in`); only the owner's own in the others. None when no entry can
    count."""
    whole = [s.holding_id for s in scopes if s.source == "manual" and s.whole]
    partial = [s.holding_id for s in scopes if s.source == "manual" and not s.whole]
    owned = (
        LedgerEntry.owner_child_id.is_(None)
        if owner is None
        else LedgerEntry.owner_child_id == owner
    )
    counted: list[ColumnElement[bool]] = []
    if whole:
        # Only a child has a manual holding whole: the household's own accounts are partial.
        mine = or_(LedgerEntry.owner_child_id.is_(None), LedgerEntry.owner_child_id == owner)
        counted.append(and_(LedgerEntry.holding_id.in_(whole), mine))
    if partial:
        counted.append(and_(LedgerEntry.holding_id.in_(partial), owned))
    return or_(*counted) if counted else None


async def _ledger_units(
    session: AsyncSession, scopes: Sequence[HoldingScope], owner: Owner, until: date
) -> _Units:
    instrument_of = {s.holding_id: s.instrument_id for s in scopes}
    counted = _counted(scopes, owner)
    if counted is None:
        return _Units([])
    rows = await session.execute(
        select(LedgerEntry.holding_id, LedgerEntry.day, LedgerEntry.units).where(
            counted, LedgerEntry.day <= until
        )
    )
    return _Units((instrument_of[h], day, units) for h, day, units in rows.tuples())


async def owner_entries(
    session: AsyncSession,
    scopes: Sequence[HoldingScope],
    owner: Owner,
    *,
    until: date | None = None,
) -> list[LedgerEntry]:
    """The ledger entries that count for `owner` in these holdings (up to `until`), newest
    first: what a line's History lists."""
    counted = _counted(scopes, owner)
    if counted is None:
        return []
    query = select(LedgerEntry).where(counted)
    if until is not None:
        query = query.where(LedgerEntry.day <= until)
    rows = await session.execute(
        query.order_by(LedgerEntry.day.desc(), LedgerEntry.created_at.desc(), LedgerEntry.id.desc())
    )
    return list(rows.scalars())


# Valuing


@dataclass
class _Pass:
    """Prices and rates read once per valuation pass: `fx.rate` costs two queries a call."""

    session: AsyncSession
    currency: str
    _prices: dict[tuple[uuid.UUID, date], prices.PriceRow | None] = field(default_factory=dict)
    _latest: dict[uuid.UUID, prices.PriceRow] | None = None
    _rates: dict[tuple[date, str], Decimal | None] = field(default_factory=dict)

    async def preload(self, instrument_ids: Iterable[uuid.UUID], start: date, end: date) -> None:
        """Read every price and rate a run of days from `start` to `end` needs, in a few
        queries rather than one per instrument and day: the same answers, read at once."""
        ids = sorted(set(instrument_ids))
        if not ids or start > end:
            return
        found = await prices.prices_between(self.session, ids, start, end)
        self._prices.update(found)
        currencies = {row.currency for row in found.values() if row is not None}
        self._rates.update(
            await fx.rates_between(self.session, currencies, self.currency, start, end)
        )

    async def price(
        self, instrument_id: uuid.UUID, day: date, live: bool, every: Sequence[uuid.UUID]
    ) -> prices.PriceRow | None:
        if live:
            if self._latest is None:
                self._latest = await prices.latest_prices(self.session, every)
            return self._latest.get(instrument_id)
        key = (instrument_id, day)
        if key not in self._prices:
            self._prices[key] = await prices.price_on(self.session, instrument_id, day)
        return self._prices[key]

    async def worth(
        self, price: prices.PriceRow | None, day: date, units: Decimal
    ) -> Decimal | None:
        """`units` at `price`, in the base currency; None without a price or a rate."""
        if price is None:
            return None
        return await self.to_base(day, units * price.price, price.currency)

    async def to_base(self, day: date, amount: Decimal, currency: str) -> Decimal | None:
        key = (day, currency)
        if key not in self._rates:
            self._rates[key] = await fx.rate(self.session, day, currency, self.currency)
        factor = self._rates[key]
        return None if factor is None else (amount * factor).quantize(fx.MONEY)


async def _held(
    session: AsyncSession, scopes: Sequence[HoldingScope], units: _Units, day: date
) -> dict[uuid.UUID, Decimal]:
    """Units per instrument at the end of `day`: the ledger's, and Kraken's."""
    held = units.on(day)
    kraken = [s for s in scopes if s.source == "exchange"]
    if kraken:
        found = await exchange_units(session, [s.holding_id for s in kraken], day)
        for s in kraken:
            held[s.instrument_id] = held.get(s.instrument_id, ZERO) + found.get(s.holding_id, ZERO)
    return held


async def _value(
    p: _Pass,
    scopes: Sequence[HoldingScope],
    units: _Units,
    day: date,
    *,
    live: bool = False,
) -> tuple[DayValue, set[uuid.UUID]]:
    """The day's value, and the instruments left out of it."""
    kinds = {s.instrument_id: s.kind for s in scopes}
    every = sorted(kinds)
    held = await _held(p.session, scopes, units, day)
    before = await _held(p.session, scopes, units, day - timedelta(days=1))
    value, added = ZERO, ZERO
    by_kind: dict[str, Decimal] = {}
    missing: set[uuid.UUID] = set()
    yesterday = day - timedelta(days=1)
    for instrument_id in every:
        now, was = held.get(instrument_id, ZERO), before.get(instrument_id, ZERO)
        if now == 0 and was == 0:
            continue
        price = await p.price(instrument_id, day, live, every)
        # What yesterday's total counted of this line: nothing when it was left out then.
        counted: Decimal | None = None
        if was != 0:
            counted = await p.worth(
                await p.price(instrument_id, yesterday, False, every), yesterday, was
            )
        worth = await p.worth(price, day, now)
        if price is None or worth is None:
            if now != 0:
                missing.add(instrument_id)
            if counted is not None:
                # Leaving the totals: removed at what it counted for.
                added -= counted
            continue
        if now != 0:
            value += worth
            kind = kinds[instrument_id]
            by_kind[kind] = by_kind.get(kind, ZERO) + worth
        # Entering the totals (no price or rate yesterday) adds the whole line, so the
        # change minus added stays what the market did.
        entered = now - (was if counted is not None else ZERO)
        if entered != 0:
            added += await p.worth(price, day, entered) or ZERO
    return DayValue(value, by_kind, added, len(missing), p.currency), missing


async def _base_currency(session: AsyncSession) -> str:
    return (await household_service.require_household(session)).base_currency


async def value_on(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, day: date, *, live: bool = False
) -> DayValue:
    """What `owner`'s holdings were worth at the end of `day`, in the base currency. `live`
    takes each listing's latest quote instead of the newest one on or before the day."""
    p = _Pass(session, await _base_currency(session))
    scopes = await scope(session, household_id, owner)
    units = await _ledger_units(session, scopes, owner, day)
    return (await _value(p, scopes, units, day, live=live))[0]


# Lines


@dataclass(frozen=True)
class HoldingPosition:
    """What one holding holds for the owner, and its worth in the base currency (None without
    a price or a rate)."""

    scope: HoldingScope
    units: Decimal
    value: Decimal | None


@dataclass(frozen=True)
class Upcoming:
    units: Decimal
    day: date


@dataclass(frozen=True)
class Position:
    """One instrument, summed across the owner's holdings of it."""

    instrument_id: uuid.UUID
    kind: str
    units: Decimal
    price: prices.PriceRow | None
    # In the base currency; None when left out of the totals.
    value: Decimal | None
    # Only the holdings that hold something (or have units coming).
    holdings: tuple[HoldingPosition, ...]
    # Net units in entries dated after `day`, and the first such day; None when none. They are
    # in no figure here: not the units, the value, the worth or the total.
    upcoming: Upcoming | None = None
    # Held no more, but with an entry in the last `SOLD_OUT_DAYS`: listed, at no units and a
    # value of nothing, so a mistaken sale stays in reach of History.
    sold_out: bool = False


@dataclass(frozen=True)
class Positions:
    # The same figure as `value_on(..., live=True)`: the lines' values add up to it.
    total: DayValue
    lines: list[Position]


@dataclass(frozen=True)
class _Coming:
    # The holdings with entries after the day, and each instrument's net upcoming units.
    holdings: set[tuple[uuid.UUID, uuid.UUID]]
    by_instrument: dict[uuid.UUID, Upcoming]


async def _upcoming(
    session: AsyncSession, scopes: Sequence[HoldingScope], owner: Owner, day: date
) -> _Coming:
    """Entries dated after `day` that count for `owner` (tomorrow's, for a person ahead of
    UTC). A net of none (a buy and a sale of the same units) says nothing."""
    counted = _counted(scopes, owner)
    if counted is None:
        return _Coming(set(), {})
    rows = await session.execute(
        select(LedgerEntry.holding_id, LedgerEntry.day, LedgerEntry.units).where(
            counted, LedgerEntry.day > day
        )
    )
    instrument_of = {s.holding_id: s.instrument_id for s in scopes}
    net: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    first: dict[uuid.UUID, date] = {}
    holdings: set[tuple[uuid.UUID, uuid.UUID]] = set()
    for holding_id, entry_day, units in rows.tuples():
        instrument_id = instrument_of[holding_id]
        net[instrument_id] += units
        first[instrument_id] = min(first.get(instrument_id, entry_day), entry_day)
        holdings.add((holding_id, instrument_id))
    return _Coming(
        holdings,
        {i: Upcoming(total, first[i]) for i, total in net.items() if total != 0},
    )


# How long a line held no more stays listed after its last entry.
SOLD_OUT_DAYS = timedelta(days=30)


async def positions(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, day: date
) -> Positions:
    """What `owner` holds at the end of `day`, line by line, at each listing's latest quote:
    units per holding and value. A line that holds
    nothing is left out, unless its last entry is at most `SOLD_OUT_DAYS` old: it is then
    listed as sold out (no units, a value of nothing), in no total."""
    p = _Pass(session, await _base_currency(session))
    scopes = await scope(session, household_id, owner)
    units = await _ledger_units(session, scopes, owner, day)
    total, _ = await _value(p, scopes, units, day, live=True)
    entries = await owner_entries(session, scopes, owner, until=day)
    held: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    coming = await _upcoming(session, scopes, owner, day)
    coming_holdings = {h for h, i in coming.holdings if i in coming.by_instrument}
    last: dict[uuid.UUID, date] = {}
    for entry in entries:
        held[entry.holding_id] += entry.units
        last[entry.holding_id] = max(last.get(entry.holding_id, entry.day), entry.day)
    kraken = [s.holding_id for s in scopes if s.source == "exchange"]
    if kraken:
        for holding_id, found in (await exchange_units(session, kraken, day)).items():
            held[holding_id] += found
    every = sorted({s.instrument_id for s in scopes})
    grouped: dict[uuid.UUID, list[HoldingScope]] = defaultdict(list)
    sold: dict[uuid.UUID, list[HoldingScope]] = defaultdict(list)
    for s in scopes:
        if held.get(s.holding_id, ZERO) != 0 or s.holding_id in coming_holdings:
            grouped[s.instrument_id].append(s)
        elif s.holding_id in last and last[s.holding_id] >= day - SOLD_OUT_DAYS:
            sold[s.instrument_id].append(s)
    lines: list[Position] = []
    for instrument_id, holding_scopes in sold.items():
        if instrument_id in grouped:
            continue  # still held elsewhere: that line is the one listed
        lines.append(
            Position(
                instrument_id,
                holding_scopes[0].kind,
                ZERO,
                await p.price(instrument_id, day, True, every),
                ZERO,
                tuple(HoldingPosition(s, ZERO, ZERO) for s in holding_scopes),
                sold_out=True,
            )
        )
    for instrument_id, holding_scopes in grouped.items():
        line_units = sum((held[s.holding_id] for s in holding_scopes), ZERO)
        upcoming = coming.by_instrument.get(instrument_id)
        if line_units == 0 and upcoming is None:
            continue
        price = await p.price(instrument_id, day, True, every)
        value = await p.worth(price, day, line_units)
        holdings = tuple(
            [
                HoldingPosition(
                    s, held[s.holding_id], await p.worth(price, day, held[s.holding_id])
                )
                for s in holding_scopes
            ]
        )
        lines.append(
            Position(
                instrument_id, holding_scopes[0].kind, line_units, price, value, holdings, upcoming
            )
        )
    return Positions(total, lines)


# Snapshots


def _days(start: date, end: date) -> Iterable[date]:
    day = start
    while day <= end:
        yield day
        day += timedelta(days=1)


async def _write(
    session: AsyncSession,
    household_id: uuid.UUID,
    start: date,
    end: date,
    *,
    priced_only: bool = False,
) -> int:
    """Value every owner on each day and upsert the snapshots. With `priced_only`, a day on
    which a listing held then had no price yet, though it has one now, is not written.

    Holds the snapshots' lock until the transaction ends, and values only once it has it: a
    scheduled run, a recompute and a backfill never interleave, so none of them puts back rows
    computed before another's commit."""
    await _lock(session)
    p = _Pass(session, await _base_currency(session))
    owners: list[Owner] = [None, *await household_service.child_ids(session, household_id)]
    written = 0
    for owner in owners:
        scopes = await scope(session, household_id, owner)
        if not scopes:
            # Nothing held any more (the last account with holdings deleted): the days hold
            # nothing, so no snapshot keeps what was there.
            await session.execute(
                delete(ValuationSnapshot).where(
                    ValuationSnapshot.household_id == household_id,
                    _owned(owner),
                    ValuationSnapshot.day.between(start, end),
                )
            )
            continue
        units = await _ledger_units(session, scopes, owner, end)
        await p.preload((s.instrument_id for s in scopes), start - timedelta(days=1), end)
        priced_now: set[uuid.UUID] = set()
        if priced_only:
            priced_now = set(await prices.latest_prices(session, {s.instrument_id for s in scopes}))
        rows: list[dict[str, Any]] = []
        for day in _days(start, end):
            got, missing = await _value(p, scopes, units, day)
            if missing & priced_now:
                continue
            rows.append(
                {
                    "household_id": household_id,
                    "owner_child_id": owner,
                    "day": day,
                    "value": got.value,
                    "currency": got.currency,
                    "added": got.added,
                    "by_kind": {kind: str(amount) for kind, amount in got.by_kind.items()},
                    "missing": got.missing,
                }
            )
        await _upsert_snapshots(session, rows)
        written += len(rows)
    return written


async def _upsert_snapshots(session: AsyncSession, rows: list[dict[str, Any]]) -> None:
    # 8 columns a row: well under the driver's parameter limit for a year of days.
    for i in range(0, len(rows), 1000):
        stmt = insert(ValuationSnapshot).values(rows[i : i + 1000])
        stmt = stmt.on_conflict_do_update(
            constraint="valuation_snapshot_owner_day_uq",
            set_={
                "value": stmt.excluded.value,
                "currency": stmt.excluded.currency,
                "added": stmt.excluded.added,
                "by_kind": stmt.excluded.by_kind,
                "missing": stmt.excluded.missing,
                "updated_at": func.now(),
            },
        )
        await session.execute(stmt)


async def write_snapshots(
    session: AsyncSession, household_id: uuid.UUID, start: date, end: date
) -> int:
    """Write (or rewrite) the snapshots of the household and of each child from `start` to
    `end`, both included; returns how many. An owner with no holdings gets none. A closed
    month's `investment_month_close` is never touched. Flushes; the caller commits."""
    return await _write(session, household_id, start, end)


async def last_snapshot_day(session: AsyncSession, household_id: uuid.UUID) -> date | None:
    return (
        await session.execute(
            select(func.max(ValuationSnapshot.day)).where(
                ValuationSnapshot.household_id == household_id
            )
        )
    ).scalar_one()


async def queue_recompute(
    session: AsyncSession, household_id: uuid.UUID, day: date, *, refreeze: bool = True
) -> None:
    """The holdings' history changed from `day` on: when a snapshot of that day (or a later
    one) is already written, or the day is before today, queue the snapshots' recompute from
    it (`queue_from`). An entry dated today and recorded after the day's 23:30 snapshot is
    recomputed into it too, or tomorrow would read it as the market's doing; before that run,
    the run writes it. `refreeze=False` (an account changing hands, a child removed) never
    freezes a closed month again (Ruling 56)."""
    if day >= today():
        last = await last_snapshot_day(session, household_id)
        if last is None or day > last:
            return
    await queue_from(session, day, refreeze=refreeze)


async def queue_from(session: AsyncSession, day: date, *, refreeze: bool = True) -> None:
    """Queue the snapshots' recompute from `day`, for every household: after a backdated entry,
    or once exchange rates missing since `day` are caught up (`fx.catch_up`). A recompute
    already waiting from as early covers it, and is held so it can't start before this
    transaction commits. A recompute that never refreezes (`refreeze=False`, Ruling 56) is
    queued as `{"from": ..., "refreeze": false}`; a waiting one covers a new one only when it
    refreezes at least as much."""
    start = day.isoformat()
    for run in await jobs_service.queued_runs_held(session, JOB_NAME):
        waiting = run.payload.get("from")
        refreezes = run.payload.get("refreeze", True) is not False
        if isinstance(waiting, str) and waiting <= start and (refreezes or not refreeze):
            return
    payload: dict[str, Any] = {"from": start} if refreeze else {"from": start, "refreeze": False}
    await jobs_service.enqueue(session, JOB_NAME, payload)


# Variation


@dataclass(frozen=True)
class _Figure:
    day: date
    value: Decimal
    currency: str


# Columns, not entities: snapshots and closes are written by upserts, which an ORM object
# already loaded in the session would not see.
_FIGURE = (ValuationSnapshot.day, ValuationSnapshot.value, ValuationSnapshot.currency)


async def _snapshot(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, day: date
) -> _Figure | None:
    row = (
        await session.execute(
            select(*_FIGURE).where(
                ValuationSnapshot.household_id == household_id,
                _owned(owner),
                ValuationSnapshot.day == day,
            )
        )
    ).one_or_none()
    return None if row is None else _Figure(*row)


def _owned(owner: Owner) -> Any:
    if owner is None:
        return ValuationSnapshot.owner_child_id.is_(None)
    return ValuationSnapshot.owner_child_id == owner


class _Days:
    """Which days a change can start from: each day with a stored snapshot, except the days a
    waiting or running recompute is about to rewrite (`start` on, up to the day before
    `until`). The recompute writes every one of those for an owner who holds something, so
    they count as written: a backdated entry never moves the base day in the seconds before
    the job runs."""

    def __init__(
        self,
        session: AsyncSession,
        household_id: uuid.UUID,
        owner: Owner,
        start: date | None,
        until: date,
    ) -> None:
        self.session, self.household_id, self.owner = session, household_id, owner
        self.start, self.until = start, until

    async def base(self, day: date) -> date | None:
        """`day` when it has a figure, else the first day after it that has one (before
        `until`); None when none does."""
        if self.start is not None and day >= self.start:
            return day if day < self.until else None
        where = [
            ValuationSnapshot.household_id == self.household_id,
            _owned(self.owner),
            ValuationSnapshot.day >= day,
            ValuationSnapshot.day < (self.until if self.start is None else self.start),
        ]
        found = (
            await self.session.execute(select(func.min(ValuationSnapshot.day)).where(*where))
        ).scalar_one()
        if found is not None:
            return found
        if self.start is not None and self.start < self.until:
            return self.start
        return None


async def _pending_start(session: AsyncSession, on: date) -> date | None:
    """The earliest day a queued or running recompute (`{"from": ...}`) rewrites before `on`,
    clamped as the job clamps it; None when none is waiting."""
    starts: list[date] = []
    for waiting in await jobs_service.active_runs_by(session, JOB_NAME, "from"):
        try:
            start = date.fromisoformat(waiting)
        except ValueError:
            continue  # the job ignores it too
        start = max(start, on - timedelta(days=MAX_DAYS))
        if start < on:
            starts.append(start)
    return min(starts) if starts else None


def market_pct(change: Decimal, base: Decimal, added: Decimal) -> Decimal | None:
    """The market's part of a change, in percent of what was there to move: the base and what
    was put in since. Money taken out never shrinks that: the market earned on it while it
    was there. None when that comes to nothing or less."""
    invested = base + max(added, ZERO)
    if invested <= 0:
        return None
    return ((change - added) * 100 / invested).quantize(PERCENT)


# Each instrument held, and its worth in the base currency: None without a price or a rate.
Lines = dict[uuid.UUID, Decimal | None]


async def _lines(
    p: _Pass, scopes: Sequence[HoldingScope], units: _Units, day: date, *, live: bool = False
) -> Lines:
    """Each instrument held at the end of `day`, and its worth that day."""
    every = sorted({s.instrument_id for s in scopes})
    out: Lines = {}
    for instrument_id, held in (await _held(p.session, scopes, units, day)).items():
        if held == 0:
            continue
        price = await p.price(instrument_id, day, live, every)
        out[instrument_id] = await p.worth(price, day, held)
    return out


async def _flow(
    p: _Pass,
    every: Sequence[uuid.UUID],
    instrument_id: uuid.UUID,
    day: date,
    units: Decimal,
    today: date,
) -> Decimal:
    """What `units` bought (or, negative, sold) on `day` put in, at that day's price. A day the
    listing had no price yet (a buy priced from the next day on) takes the first price after
    it; today's, the latest quote. Nothing when it has none up to today."""
    at = day
    while at <= today:
        live = at == today
        worth = await p.worth(await p.price(instrument_id, at, live, every), at, units)
        if worth is not None:
            return worth
        at += timedelta(days=1)
    return ZERO


@dataclass(frozen=True)
class _Compared:
    change: Change
    # The base day's lines (`_lines`), and what the ledger put in (or took out) on each day
    # after it, up to today: the same flows as `change.added`, day by day.
    then: Lines
    flows: dict[date, Decimal]


async def _compare(
    p: _Pass,
    scopes: Sequence[HoldingScope],
    units: _Units,
    now: Lines,
    base_day: date,
    today: date,
) -> _Compared:
    """Today against `base_day`, like with like (Ruling 42): a holding with no price (or rate)
    on either day is left out of both ends and of what was added, so a listing priced late
    never reads as money put in or as the market's. Added is what the ledger's units moved,
    day by day, at that day's price: never a line entering or leaving the totals. (Kraken's
    units have no ledger yet: when they come, their deposits need flows of their own.)"""
    every = sorted({s.instrument_id for s in scopes})
    then = await _lines(p, scopes, units, base_day)
    unpriced_then = {i for i, worth in then.items() if worth is None}
    unpriced_now = {i for i, worth in now.items() if worth is None}
    base = change = added = ZERO
    flows: dict[date, Decimal] = defaultdict(Decimal)
    for instrument_id in every:
        if instrument_id in unpriced_then or instrument_id in unpriced_now:
            continue
        was = then.get(instrument_id) or ZERO
        is_ = now.get(instrument_id) or ZERO
        base += was
        change += is_ - was
        for day, moved in units.flows(instrument_id, base_day, today):
            flow = await _flow(p, every, instrument_id, day, moved, today)
            flows[day] += flow
            added += flow
    # Counted: the lines priced now that had no price on the base day. One with no price today
    # is left out too, but the Worth's ⓘ names it already.
    left_out = len(unpriced_then - unpriced_now)
    return _Compared(
        Change(base_day, change, market_pct(change, base, added), added, left_out),
        then,
        dict(flows),
    )


async def _change(
    p: _Pass,
    scopes: Sequence[HoldingScope],
    units: _Units,
    now: Lines,
    base_day: date,
    today: date,
) -> Change:
    return (await _compare(p, scopes, units, now, base_day, today)).change


async def variation(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, today: date
) -> Variation:
    """Today's live value against the day 30 days ago (a rolling window, Ruling 37) and
    against 31 December. Without a snapshot of that day, the first one after it is the base,
    and its day says so ("Since 23 Oct"). A closed month's frozen figure is the plan's, never
    a base here.

    The snapshots say which days can be a base; the figures are worked out here, line by line,
    from the ledger and the prices and rates stored: only lines priced on both days count
    (`_change`). While a recompute waits or runs, the days it rewrites count as written
    (`_Days`)."""
    p = _Pass(session, await _base_currency(session))
    scopes = await scope(session, household_id, owner)
    units = await _ledger_units(session, scopes, owner, today)
    start = await _pending_start(session, today) if scopes else None
    days = _Days(session, household_id, owner, start, today)
    recent = await days.base(today - RECENT_DAYS)
    year = await days.base(date(today.year - 1, 12, 31))
    bases = [d for d in (recent, year) if d is not None]
    if not bases:
        return Variation(None, None)
    await p.preload((s.instrument_id for s in scopes), min(bases), today - timedelta(days=1))
    now = await _lines(p, scopes, units, today, live=True)
    return Variation(
        last_30_days=None
        if recent is None
        else await _change(p, scopes, units, now, recent, today),
        since_year=None if year is None else await _change(p, scopes, units, now, year, today),
    )


# Value over time


Range = Literal["last_30_days", "since_year", "all"]
Step = Literal["day", "week"]
# "All" keeps one point a week once it spans more days than this.
DAILY_DAYS = 400


@dataclass(frozen=True)
class HistoryPoint:
    day: date
    value: Decimal
    # What the ledger put in (or took out) since the first point, at the prices of its days:
    # nothing on the first point.
    put_in: Decimal


@dataclass(frozen=True)
class History:
    currency: str
    range: Range
    # Where the range would start: today less 30 days, 31 December, or (all) the first point.
    nominal_start: date
    step: Step
    # Ascending; the last one is today, at the live quotes.
    points: list[HistoryPoint]
    # The range's change, from the first point's day: the KPI cell's own figure. None with
    # fewer than two points.
    change: Change | None


def _nominal(range_: Range, today: date) -> date:
    if range_ == "last_30_days":
        return today - RECENT_DAYS
    if range_ == "since_year":
        return date(today.year - 1, 12, 31)
    return date.min


def _weekly(points: list[HistoryPoint]) -> list[HistoryPoint]:
    """The first point, the last of each ISO week after it, and today (the last)."""
    first, *middle, last = points
    kept: dict[tuple[int, int], HistoryPoint] = {}
    for point in middle:
        year, week, _ = point.day.isocalendar()
        kept[(year, week)] = point
    return [first, *kept.values(), last]


async def value_history(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, range_: Range, today: date
) -> History:
    """`owner`'s value on each day of the range, and the money the ledger put in since its
    first day (Ruling 61): the stored snapshots up to yesterday, and today at the live quotes.

    The first day is the KPI cell's base (`variation`'s, from the same days, a waiting
    recompute's included), or for "all" the owner's first snapshot; `change` is the cell's
    figure from it, so the chart and the cell agree to the cent. `put_in` counts only the
    ledger's flows, of the same lines as `change` (Ruling 42): the last point's is
    `change.added`. A day with no snapshot is left out, never a zero. "All" past
    `DAILY_DAYS` days keeps the last snapshot of each ISO week."""
    currency = await _base_currency(session)
    p = _Pass(session, currency)
    scopes = await scope(session, household_id, owner)
    units = await _ledger_units(session, scopes, owner, today)
    start = await _pending_start(session, today) if scopes else None
    days = _Days(session, household_id, owner, start, today)
    nominal = _nominal(range_, today)
    first = await days.base(nominal)
    if first is None:
        now = await _lines(p, scopes, units, today, live=True)
        priced = [worth for worth in now.values() if worth is not None]
        alone = [HistoryPoint(today, sum(priced, ZERO), ZERO)] if priced else []
        return History(currency, range_, today if range_ == "all" else nominal, "day", alone, None)
    await p.preload((s.instrument_id for s in scopes), first, today - timedelta(days=1))
    now = await _lines(p, scopes, units, today, live=True)
    compared = await _compare(p, scopes, units, now, first, today)
    rows = await session.execute(
        select(ValuationSnapshot.day, ValuationSnapshot.value)
        .where(
            ValuationSnapshot.household_id == household_id,
            _owned(owner),
            ValuationSnapshot.day.between(first, today - timedelta(days=1)),
        )
        .order_by(ValuationSnapshot.day)
    )
    values = {day: value for day, value in rows.tuples()}
    if first not in values:
        # A waiting recompute's day, not written yet: its figure, as the job will write it.
        values[first] = sum((w for w in compared.then.values() if w is not None), ZERO)
    values[today] = sum((w for w in now.values() if w is not None), ZERO)
    flows = sorted(compared.flows.items())
    points: list[HistoryPoint] = []
    put_in, i = ZERO, 0
    for day in sorted(values):
        while i < len(flows) and flows[i][0] <= day:
            put_in += flows[i][1]
            i += 1
        points.append(HistoryPoint(day, values[day], ZERO if day == first else put_in))
    step: Step = "day"
    if range_ == "all" and (today - first).days > DAILY_DAYS:
        points, step = _weekly(points), "week"
    return History(
        currency,
        range_,
        first if range_ == "all" else nominal,
        step,
        points,
        compared.change,
    )


# Month close


def _last_day(month: date) -> date:
    first = month.replace(day=1)
    return (first + timedelta(days=32)).replace(day=1) - timedelta(days=1)


async def _lock(session: AsyncSession) -> None:
    """The snapshots' lock, held until the transaction ends (re-taking it is free)."""
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtext(JOB_NAME))))


async def freeze_month(session: AsyncSession, household_id: uuid.UUID, month: date) -> None:
    """Keep the household's investments value on the month's last day, from that day's
    snapshot (computed first when missing). Closing a month again, or a recompute
    (`refreeze_from`: a ledger change's, a rates catch-up's, or the daily run's redo of a
    failed one), takes the figure anew; the plain daily run and the backfill never change
    it."""
    await _lock(session)  # before reading: a recompute in flight finishes first
    last = _last_day(month)
    snap = await _snapshot(session, household_id, None, last)
    if snap is None:
        await write_snapshots(session, household_id, last, last)
        snap = await _snapshot(session, household_id, None, last)
    value = snap.value if snap is not None else ZERO
    currency = snap.currency if snap is not None else await _base_currency(session)
    stmt = insert(InvestmentMonthClose).values(
        household_id=household_id, month=month.replace(day=1), value=value, currency=currency
    )
    await session.execute(
        stmt.on_conflict_do_update(
            constraint="investment_month_close_month_uq",
            set_={"value": value, "currency": currency, "updated_at": func.now()},
        )
    )


async def refreeze_from(session: AsyncSession, household_id: uuid.UUID, start: date) -> int:
    """Freeze again every closed month whose last day is `start` or later, from the snapshots
    just rewritten: the ledger changed on or before that day (an entry recorded late, deleted,
    moved to another market, or an account deleted). The frozen figure keeps a close safe from
    later price corrections, not from holdings recorded after it: those were held then.
    Returns how many. Call it after `write_snapshots` from `start`, in its transaction."""
    months = (
        await session.execute(
            select(InvestmentMonthClose.month)
            .where(InvestmentMonthClose.household_id == household_id)
            .order_by(InvestmentMonthClose.month)
        )
    ).scalars()
    refrozen = 0
    for month in [m for m in months if _last_day(m) >= start]:
        await freeze_month(session, household_id, month)
        refrozen += 1
    return refrozen


# History and backfill


async def _has_close(session: AsyncSession, instrument_id: uuid.UUID, day: date) -> bool:
    found = await session.execute(
        select(Price.id)
        .where(Price.instrument_id == instrument_id, Price.is_close.is_(True), Price.day <= day)
        .limit(1)
    )
    return found.first() is not None


async def _fetch(session: AsyncSession, svc: Pricing, instrument: Instrument, start: date) -> bool:
    """Closes from `start` on, as far as the sources go; False when none could be had.

    - CoinGecko serves 365 days at most, and silently less when asked for more: the start is
      clamped to that.
    - Alpha Vantage's free key serves only its compact series (130 days): when Yahoo can't
      serve a longer range, the last 130 days are asked for instead, so the figures run from
      there rather than not at all.
    """
    now = today()
    if instrument.kind == "crypto":
        start = max(start, now - timedelta(days=MAX_HISTORY_DAYS - 1))
    try:
        await prices.fetch_history(session, svc, instrument, start)
        return True
    except PriceError as exc:
        error: PriceError = exc
    compact = now - timedelta(days=COMPACT_DAYS)
    if instrument.kind != "crypto" and start < compact:
        try:
            await prices.fetch_history(session, svc, instrument, compact)
            return True
        except PriceError as exc:
            error = exc
    # Those days are valued without the listing (counted in `missing`). Never a URL.
    log.warning(
        "price history unavailable",
        extra={
            "instrument_id": str(instrument.id),
            "kind": instrument.kind,
            "symbol": instrument.symbol,
            "start": start.isoformat(),
            "end": now.isoformat(),
            "error": type(error).__name__,
        },
    )
    return False


async def load_history(
    session: AsyncSession, svc: Pricing, household_id: uuid.UUID, start: date, end: date
) -> int:
    """Make sure each listing held between `start` and `end` has its closes from `start` (or
    its first entry, if later), and the ECB's rates that far back. A source that can't answer
    is logged and skipped: those days are valued without it. Returns how many listings' closes
    couldn't be had."""
    rows = await session.execute(
        select(Holding.instrument_id, func.min(LedgerEntry.day))
        .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
        .join(Instrument, Instrument.id == Holding.instrument_id)
        .where(Instrument.household_id == household_id)
        .group_by(Holding.instrument_id)
    )
    firsts = {instrument_id: first for instrument_id, first in rows.tuples()}
    kraken = set(
        (
            await session.execute(
                select(Holding.instrument_id)
                .join(Instrument, Instrument.id == Holding.instrument_id)
                .where(Instrument.household_id == household_id, Holding.source == "exchange")
            )
        ).scalars()
    )
    wanted = set(firsts) | kraken
    if not wanted:
        return 0
    instruments = (
        await session.execute(select(Instrument).where(Instrument.id.in_(wanted)))
    ).scalars()
    currency = await _base_currency(session)
    foreign = False
    failed = 0
    for instrument in sorted(instruments, key=lambda i: i.symbol):
        first = firsts.get(instrument.id)
        needed = max(start, first) if first is not None else start
        if needed > end:
            continue
        foreign = foreign or instrument.currency != currency
        if not await _has_close(session, instrument.id, needed):
            if not await _fetch(session, svc, instrument, needed - HISTORY_MARGIN):
                failed += 1
    if foreign:
        oldest = (await session.execute(select(func.min(FxRate.day)))).scalar_one()
        if oldest is None or oldest > start - HISTORY_MARGIN:
            try:
                await fx.refresh_rates(session, full=True)
            except fx.FxUnavailable as exc:
                # The message carries a status code at most, never a body.
                log.warning("ecb rates unavailable", extra={"cause": str(exc)})
    return failed


@dataclass(frozen=True)
class Backfill:
    written: int
    # Listings whose closes couldn't be had (`load_history`).
    history_failed: int


async def backfill(session: AsyncSession, svc: Pricing, household_id: uuid.UUID) -> Backfill:
    """Value every day of the year so far, from the ledger's units then and the closes and
    rates of each day: from 31 December, so that "since January" has its base (or from 30 days
    ago when that is earlier, so that "Last 30 days" has its own), to yesterday (the daily run
    writes today). Days before a listing held then had any price, where its
    history couldn't be had, are not written: the figures run from the first snapshot
    instead. Returns how many snapshots were written, and how many listings had no history.
    Flushes; the caller commits."""
    now = today()
    start = min(date(now.year - 1, 12, 31), now - RECENT_DAYS)
    end = now - timedelta(days=1)
    failed = await load_history(session, svc, household_id, start, end)
    written = await _write(session, household_id, start, end, priced_only=True)
    return Backfill(written, failed)
