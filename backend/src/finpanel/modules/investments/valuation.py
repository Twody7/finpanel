"""What the holdings are worth: on a day and per owner, the daily snapshots, the change since
last month and since January, a closed month's frozen figure, and the backfill.

Investments means the holdings only: broker cash is cash, and never in these figures.

- **Owner.** None is the household; a child's id is that child. An account a child owns makes
  everything in it the child's; in the household's own accounts each entry's owner decides.
  A Kraken holding counts for whoever owns its account.
- **Value.** Units at the end of the day times the newest price on or before it, converted at
  that day's ECB rate. A stale price still counts at its last value. A listing never priced by
  that day (or whose price has no rate to convert it) is left out and counted in `missing`:
  never as a silent zero.
- **Added.** Per instrument and owner, the change in units over the day times that day's price:
  a move between two accounts of one owner adds nothing, and units at Kraken (not written
  yet: a seam) count without a ledger. Value change minus added is what the market did.
- **Snapshots** keep a day's figures per owner (`valuation_snapshot`); a month close keeps the
  household's last-day value apart (`investment_month_close`). Only a recompute re-freezes
  it (a ledger change's, a rates catch-up's, or the daily run's redo of a failed one), from a
  day on or before its last day (`refreeze_from`), valued at the prices then stored; a price
  correction alone, the plain daily run and the backfill never touch it.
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
from typing import Any

from sqlalchemy import ColumnElement, and_, delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking import service as banking
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import cost, fx, prices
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


@dataclass(frozen=True)
class Variation:
    since_month: Change | None
    since_year: Change | None


# Who counts


def owner_of(account_owner: Owner, entry_owner: Owner) -> Owner:
    """Whose an entry is: the child who owns its account, else the entry's own owner."""
    return account_owner if account_owner is not None else entry_owner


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
        for instrument_id, by_day in deltas.items():
            days = sorted(by_day)
            running, totals = ZERO, []
            for day in days:
                running += by_day[day]
                totals.append(running)
            self._days[instrument_id], self._totals[instrument_id] = days, totals

    def on(self, day: date) -> dict[uuid.UUID, Decimal]:
        held: dict[uuid.UUID, Decimal] = {}
        for instrument_id, days in self._days.items():
            i = bisect.bisect_right(days, day)
            if i:
                held[instrument_id] = self._totals[instrument_id][i - 1]
        return held


def _counted(scopes: Sequence[HoldingScope], owner: Owner) -> ColumnElement[bool] | None:
    """The ledger entries that count for `owner` in these holdings: all of a holding the owner
    has whole, only the owner's own in the others. None when no entry can count."""
    whole = [s.holding_id for s in scopes if s.source == "manual" and s.whole]
    partial = [s.holding_id for s in scopes if s.source == "manual" and not s.whole]
    owned = (
        LedgerEntry.owner_child_id.is_(None)
        if owner is None
        else LedgerEntry.owner_child_id == owner
    )
    counted: list[ColumnElement[bool]] = []
    if whole:
        counted.append(LedgerEntry.holding_id.in_(whole))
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
    first: what a line's History lists and its cost is worked out from."""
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
    held, before = units.on(day), units.on(day - timedelta(days=1))
    kraken = [s for s in scopes if s.source == "exchange"]
    if kraken:
        ids = [s.holding_id for s in kraken]
        for at, into in ((day, held), (day - timedelta(days=1), before)):
            found = await exchange_units(p.session, ids, at)
            for s in kraken:
                into[s.instrument_id] = into.get(s.instrument_id, ZERO) + found.get(
                    s.holding_id, ZERO
                )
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
    # Worth less cost over the units whose price paid is known; None when there are none, or
    # no price or rate to value them.
    paid_vs_worth: Decimal | None
    # True when some units' price paid isn't known.
    partial: bool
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
    units per holding, value, and paid vs worth (each buy's cost converted at its own day's
    rate, so the figure keeps the gain or loss on the exchange rate). A line that holds
    nothing is left out, unless its last entry is at most `SOLD_OUT_DAYS` old: it is then
    listed as sold out (no units, a value of nothing), in no total."""
    p = _Pass(session, await _base_currency(session))
    scopes = await scope(session, household_id, owner)
    units = await _ledger_units(session, scopes, owner, day)
    total, _ = await _value(p, scopes, units, day, live=True)
    entries = await owner_entries(session, scopes, owner, until=day)
    held: dict[uuid.UUID, Decimal] = defaultdict(Decimal)
    by_instrument: dict[uuid.UUID, list[LedgerEntry]] = defaultdict(list)
    instrument_of = {s.holding_id: s.instrument_id for s in scopes}
    coming = await _upcoming(session, scopes, owner, day)
    coming_holdings = {h for h, i in coming.holdings if i in coming.by_instrument}
    last: dict[uuid.UUID, date] = {}
    for entry in entries:
        held[entry.holding_id] += entry.units
        by_instrument[instrument_of[entry.holding_id]].append(entry)
        last[entry.holding_id] = max(last.get(entry.holding_id, entry.day), entry.day)
    kraken = [s.holding_id for s in scopes if s.source == "exchange"]
    if kraken:
        for holding_id, found in (await exchange_units(session, kraken, day)).items():
            held[holding_id] += found
    rows = await session.execute(
        select(Instrument.id, Instrument.currency).where(
            Instrument.id.in_({s.instrument_id for s in scopes})
        )
    )
    # A Result has keys(): dict() would read it as a mapping.
    currencies = {instrument_id: currency for instrument_id, currency in rows.tuples()}
    every = sorted(currencies)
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
                None,
                False,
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
        own = by_instrument.get(instrument_id, [])
        # Each priced buy's cost at its own day's rate; without one, its units' cost is unknown.
        paid = {
            e.id: await p.to_base(
                e.day, e.units * e.price + (e.fees or ZERO), currencies[instrument_id]
            )
            for e in own
            if e.type == "buy" and e.price is not None
        }
        basis = cost.position_cost(own, currencies[instrument_id], cost.Costs(p.currency, paid))
        gain: Decimal | None = None
        if value is not None and basis.known_units > 0:
            # Worth is in the base currency: so must the cost be, or there is no gain to say.
            known = await p.worth(price, day, basis.known_units)
            if known is not None and basis.currency == p.currency:
                gain = known - basis.known_cost
        lines.append(
            Position(
                instrument_id,
                holding_scopes[0].kind,
                line_units,
                price,
                value,
                gain,
                basis.known_units != line_units,
                holdings,
                upcoming,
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


async def queue_recompute(session: AsyncSession, household_id: uuid.UUID, day: date) -> None:
    """The holdings' history changed from `day` on: when a snapshot of that day (or a later
    one) is already written, or the day is before today, queue the snapshots' recompute from
    it (`queue_from`). An entry dated today and recorded after the day's 23:30 snapshot is
    recomputed into it too, or tomorrow would read it as the market's doing; before that run,
    the run writes it."""
    if day >= today():
        last = await last_snapshot_day(session, household_id)
        if last is None or day > last:
            return
    await queue_from(session, day)


async def queue_from(session: AsyncSession, day: date) -> None:
    """Queue the snapshots' recompute from `day`, for every household: after a backdated entry,
    or once exchange rates missing since `day` are caught up (`fx.catch_up`). A recompute
    already waiting from as early covers it, and is held so it can't start before this
    transaction commits."""
    start = day.isoformat()
    for run in await jobs_service.queued_runs_held(session, JOB_NAME):
        waiting = run.payload.get("from")
        if isinstance(waiting, str) and waiting <= start:
            return
    await jobs_service.enqueue(session, JOB_NAME, {"from": start})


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
    """The figures a change is worked out from: each day's stored snapshot, except the days a
    waiting or running recompute is about to rewrite (`from` on). Those are valued here, from
    the ledger and the stored prices and rates, exactly as the recompute will value them: a
    backdated entry is never read as the market's doing in the seconds before the job runs.
    """

    def __init__(
        self,
        session: AsyncSession,
        household_id: uuid.UUID,
        owner: Owner,
        pending: dict[date, DayValue] | None = None,
    ) -> None:
        self.session, self.household_id, self.owner = session, household_id, owner
        self.pending = pending or {}
        # The first day the recompute rewrites; None when every day is the stored one.
        self.start = min(self.pending) if self.pending else None

    def _stored(self) -> list[ColumnElement[bool]]:
        where = [ValuationSnapshot.household_id == self.household_id, _owned(self.owner)]
        if self.start is not None:
            where.append(ValuationSnapshot.day < self.start)
        return where

    def _figure(self, day: date) -> _Figure:
        got = self.pending[day]
        return _Figure(day, got.value, got.currency)

    async def on(self, day: date) -> _Figure | None:
        if self.start is not None and day >= self.start:
            return self._figure(day) if day in self.pending else None
        return await _snapshot(self.session, self.household_id, self.owner, day)

    async def first_after(self, day: date, until: date) -> _Figure | None:
        row = (
            await self.session.execute(
                select(*_FIGURE)
                .where(*self._stored(), ValuationSnapshot.day > day, ValuationSnapshot.day < until)
                .order_by(ValuationSnapshot.day)
                .limit(1)
            )
        ).one_or_none()
        if row is not None:
            return _Figure(*row)
        later = sorted(d for d in self.pending if day < d < until)
        return self._figure(later[0]) if later else None

    async def added(self, after: date, before: date) -> Decimal:
        """What the days strictly between `after` and `before` added."""
        stored = (
            await self.session.execute(
                select(func.coalesce(func.sum(ValuationSnapshot.added), ZERO)).where(
                    *self._stored(), ValuationSnapshot.day > after, ValuationSnapshot.day < before
                )
            )
        ).scalar_one()
        live = sum((v.added for d, v in self.pending.items() if after < d < before), ZERO)
        return Decimal(stored) + live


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


async def _pending(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, start: date, on: date
) -> dict[date, DayValue] | None:
    """The owner's figures from `start` to the day before `on`, as the recompute will write
    them; None when the owner holds nothing (the recompute writes nothing for them)."""
    scopes = await scope(session, household_id, owner)
    if not scopes:
        return None
    end = on - timedelta(days=1)
    p = _Pass(session, await _base_currency(session))
    units = await _ledger_units(session, scopes, owner, end)
    await p.preload((s.instrument_id for s in scopes), start - timedelta(days=1), end)
    return {day: (await _value(p, scopes, units, day))[0] for day in _days(start, end)}


def market_pct(change: Decimal, base: Decimal, added: Decimal) -> Decimal | None:
    """The market's part of a change, in percent of what was there to move: the base and what
    was put in since. Money taken out never shrinks that: the market earned on it while it
    was there. None when that comes to nothing or less."""
    invested = base + max(added, ZERO)
    if invested <= 0:
        return None
    return ((change - added) * 100 / invested).quantize(PERCENT)


async def _base(
    session: AsyncSession,
    days: _Days,
    day: date,
    current: DayValue,
    until: date,
    *,
    frozen: bool,
) -> tuple[date, Decimal] | None:
    """The figure to compare with: a month's frozen close, else the day's snapshot, else the
    first snapshot after it (before `until`). None when there is nothing to compare with. A
    close whose last day a waiting recompute rewrites is about to be frozen again from it
    (`refreeze_from`): that figure, valued here, is the one compared with meanwhile."""
    if frozen and (days.start is None or day < days.start):
        close = (
            await session.execute(
                select(InvestmentMonthClose.value, InvestmentMonthClose.currency).where(
                    InvestmentMonthClose.household_id == days.household_id,
                    InvestmentMonthClose.month == day.replace(day=1),
                )
            )
        ).one_or_none()
        if close is not None and close.currency == current.currency:
            return day, close.value
    snap = await days.on(day) or await days.first_after(day, until)
    if snap is None or snap.currency != current.currency:
        return None
    return snap.day, snap.value


async def _change(
    session: AsyncSession,
    days: _Days,
    current: DayValue,
    on: date,
    base_day: date,
    *,
    frozen: bool,
) -> Change | None:
    base = await _base(session, days, base_day, current, on, frozen=frozen)
    if base is None:
        return None
    day, value = base
    added = await days.added(day, on) + current.added
    change = current.value - value
    return Change(day, change, market_pct(change, value, added), added)


async def variation(
    session: AsyncSession, household_id: uuid.UUID, owner: Owner, today: date
) -> Variation:
    """Today's live value against the previous month's last day (its frozen close once the
    month is closed: the household's only) and against 31 December. Without a snapshot of that
    day, the first one after it is the base, and its day says so ("Since 23 Oct"). While a
    recompute waits or runs, the days it rewrites are valued here instead (`_Days`)."""
    current = await value_on(session, household_id, owner, today, live=True)
    month_end = today.replace(day=1) - timedelta(days=1)
    year_end = date(today.year - 1, 12, 31)
    start = await _pending_start(session, today)
    pending = None
    if start is not None:
        pending = await _pending(session, household_id, owner, start, today)
    days = _Days(session, household_id, owner, pending)
    return Variation(
        since_month=await _change(session, days, current, today, month_end, frozen=owner is None),
        since_year=await _change(session, days, current, today, year_end, frozen=False),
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
    rates of each day: from 31 December, so that "since January" has its base, to yesterday
    (the daily run writes today). Days before a listing held then had any price, where its
    history couldn't be had, are not written: the figures run from the first snapshot
    instead. Returns how many snapshots were written, and how many listings had no history.
    Flushes; the caller commits."""
    now = today()
    start, end = date(now.year - 1, 12, 31), now - timedelta(days=1)
    failed = await load_history(session, svc, household_id, start, end)
    written = await _write(session, household_id, start, end, priced_only=True)
    return Backfill(written, failed)
