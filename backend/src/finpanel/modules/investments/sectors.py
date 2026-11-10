"""Listings' sectors: when Yahoo is asked, what is kept, and the overview's split by sector.

- **Source.** Yahoo alone (`Pricing.sectors`, `pricing/yahoo.py`): a share is all in its
  sector, a fund spreads by its holdings, with its bonds, cash and anything else as
  `bonds_cash`. Alpha Vantage is never asked (its daily budget is the prices'), nor CoinGecko:
  a coin is the `crypto` sector by its kind, and has no row.
- **When.** A listing added or relisted queues `JOB_NAME {"instrument_id": ...}`
  (`queue_fetch`: the request never waits on Yahoo). That run asks about it and every other
  listing with nothing kept, in one handshake with Yahoo, so the runs queued after it (a broker
  import queues one per listing) find nothing to ask. The job's monthly run asks again for a
  fund, or a listing Yahoo had nothing on, kept `FUND_AGE` or more, a share `SHARE_AGE` or
  more, and any listing with nothing kept; the daily snapshot run asks only for those with
  nothing kept (`missing_only`). Only listings held, or with an entry in the last
  `valuation.SOLD_OUT_DAYS`, are asked about (and the one a run names). At most `CONCURRENCY`
  at once; Yahoo saying too many stops the run. With `investments.fetch_sectors`
  off nothing is queued or asked, and the overview has no split by sector.
- **What is kept.** One `instrument_sector` row per listing: its weights, or `unknown` when
  Yahoo had nothing on it. A lookup Yahoo didn't answer keeps the row it had, or none.
- **The split.** The overview's priced lines held (no sold-out or never-priced one), each
  line's value spread by its weights; a line with nothing kept is `unknown`. In the base
  currency, adding up to the worth (`split`).
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections import defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import ROUND_HALF_EVEN, Decimal, InvalidOperation
from typing import Any, Final

from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments import valuation
from finpanel.modules.investments.instruments import listing_of
from finpanel.modules.investments.models import Holding, Instrument, InstrumentSector, LedgerEntry
from finpanel.modules.investments.pricing.provider import (
    SECTORS,
    WEIGHT_STEP,
    Listing,
    PriceError,
    PriceRateLimited,
    Weights,
)
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings.service import SettingsService

log = logging.getLogger("finpanel.investments")

ENABLED_KEY: Final = "investments.fetch_sectors"
JOB_NAME: Final = "investments.sectors"
SOURCE: Final = "yahoo"
# The monthly run asks again for what was kept this long ago or more: a fund's weights drift,
# a share's sector hardly moves. Under a month and a quarter, so the run on the 1st (from 28
# to 31 days apart) always finds them due.
FUND_AGE = timedelta(days=25)
SHARE_AGE = timedelta(days=85)
CONCURRENCY = 4
MONEY = Decimal("0.0001")
PERCENT = Decimal("0.01")
ZERO = Decimal(0)
UNKNOWN: Weights = {"unknown": Decimal(1)}
CRYPTO: Weights = {"crypto": Decimal(1)}


def now() -> datetime:
    """Tests patch this."""
    return datetime.now(UTC)


async def enabled(settings: SettingsService) -> bool:
    return (await settings.get(ENABLED_KEY)) is not False


def _askable() -> Any:
    """Yahoo is asked about a listing it knows, never a coin."""
    return (Instrument.kind != "crypto") & Instrument.yahoo_symbol.is_not(None)


# Reading


def _read(raw: Any) -> Weights | None:
    """A kept row's weights as Decimals; None when it holds nothing finpanel can use."""
    if not isinstance(raw, dict):
        return None
    out: Weights = {}
    for key, value in raw.items():
        try:
            weight = Decimal(str(value))
        except InvalidOperation:
            continue
        if key in SECTORS and weight.is_finite() and weight > 0:
            out[key] = weight
    return out or None


async def kept(
    session: AsyncSession, instrument_ids: Sequence[uuid.UUID]
) -> dict[uuid.UUID, Weights]:
    """The weights kept for these instruments, by instrument."""
    if not instrument_ids:
        return {}
    rows = await session.execute(
        select(InstrumentSector.instrument_id, InstrumentSector.weights).where(
            InstrumentSector.instrument_id.in_(instrument_ids)
        )
    )
    out: dict[uuid.UUID, Weights] = {}
    for instrument_id, raw in rows.tuples():
        weights = _read(raw)
        if weights is not None:
            out[instrument_id] = weights
    return out


async def pending(
    session: AsyncSession, instrument_ids: Sequence[uuid.UUID], weights: Mapping[uuid.UUID, Any]
) -> bool:
    """Whether a lookup is queued or running while one of these listings Yahoo could be
    asked about has nothing kept yet."""
    waiting = [i for i in instrument_ids if i not in weights]
    if not waiting:
        return False
    askable = (
        await session.execute(
            select(Instrument.id).where(Instrument.id.in_(waiting), _askable()).limit(1)
        )
    ).first()
    return askable is not None and await jobs_service.active_run(session, JOB_NAME) is not None


# The split


@dataclass(frozen=True)
class Valued:
    """A line held, priced: its value in the base currency."""

    instrument_id: uuid.UUID
    kind: str
    value: Decimal


@dataclass
class Slice:
    sector: str
    value: Decimal
    pct: Decimal
    # The lines in it, the largest part first.
    instrument_ids: list[uuid.UUID] = field(default_factory=list)


def _order(sector: str, value: Decimal) -> tuple[Decimal, int]:
    return (-value, SECTORS.index(sector))


def split(
    lines: Sequence[Valued], weights: Mapping[uuid.UUID, Weights], worth: Decimal
) -> list[Slice]:
    """Each line's value spread by its weights (a coin `crypto`, a line with nothing kept
    `unknown`), summed per sector: each slice to the cent's hundredth, the rounding's
    remainder on the largest so they add up to `worth`, and their percentages likewise to
    100. Slices of nothing are left out; the largest first."""
    raw: dict[str, Decimal] = defaultdict(Decimal)
    parts: dict[str, dict[uuid.UUID, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    for line in lines:
        if line.value <= 0:
            continue
        spread = CRYPTO if line.kind == "crypto" else weights.get(line.instrument_id, UNKNOWN)
        for sector, weight in spread.items():
            raw[sector] += line.value * weight
            parts[sector][line.instrument_id] += line.value * weight
    values = {s: v.quantize(MONEY, ROUND_HALF_EVEN) for s, v in raw.items()}
    values = {s: v for s, v in values.items() if v > 0}
    if not values or worth <= 0:
        return []
    order = sorted(values, key=lambda s: _order(s, values[s]))
    values[order[0]] += worth - sum(values.values(), ZERO)
    pcts = {s: (v * 100 / worth).quantize(PERCENT, ROUND_HALF_EVEN) for s, v in values.items()}
    pcts[order[0]] += Decimal(100) - sum(pcts.values(), ZERO)
    slices = [
        Slice(
            sector,
            values[sector],
            pcts[sector],
            [
                i
                for i, _ in sorted(parts[sector].items(), key=lambda item: (-item[1], str(item[0])))
            ],
        )
        for sector in values
    ]
    return sorted(slices, key=lambda s: _order(s.sector, s.value))


# Asking Yahoo


def _held() -> Any:
    """The instruments some owner holds units of, or that have an entry in the last
    `valuation.SOLD_OUT_DAYS`: the lines the overview can show."""
    since = valuation.today() - valuation.SOLD_OUT_DAYS
    return (
        select(Holding.instrument_id)
        .join(LedgerEntry, LedgerEntry.holding_id == Holding.id)
        .group_by(Holding.instrument_id)
        .having(or_(func.sum(LedgerEntry.units) > 0, func.max(LedgerEntry.day) >= since))
    )


async def _due(
    session: AsyncSession,
    household_id: uuid.UUID,
    at: datetime,
    *,
    named: uuid.UUID | None = None,
    missing_only: bool = False,
) -> list[tuple[uuid.UUID, Listing]]:
    """The household's listings held (`_held`), and `named` held or not (a listing just picked),
    that Yahoo can be asked about with nothing kept, or (unless `missing_only`) kept long enough
    ago to ask again: a share Yahoo named a sector for after `SHARE_AGE`, anything else after
    `FUND_AGE`. The oldest first. Read as plain values, so they outlive the transaction."""
    monthly = (Instrument.kind != "stock") | InstrumentSector.weights.has_key("unknown")
    stale = or_(
        ~monthly & (InstrumentSector.fetched_at <= at - SHARE_AGE),
        monthly & (InstrumentSector.fetched_at <= at - FUND_AGE),
    )
    missing = InstrumentSector.id.is_(None)
    counted: ColumnElement[bool] = Instrument.id.in_(_held())
    if named is not None:
        counted = counted | (Instrument.id == named)
    query = (
        select(Instrument)
        .outerjoin(InstrumentSector, InstrumentSector.instrument_id == Instrument.id)
        .where(
            Instrument.household_id == household_id,
            _askable(),
            counted,
            missing if missing_only else or_(missing, stale),
        )
        .order_by(Instrument.created_at, Instrument.id)
    )
    return [(i.id, listing_of(i)) for i in (await session.execute(query)).scalars()]


async def _waiting(
    session: AsyncSession, household_id: uuid.UUID, instrument_id: uuid.UUID
) -> bool:
    """Whether Yahoo can be asked about this listing of the household and nothing is kept."""
    found = await session.execute(
        select(Instrument.id)
        .outerjoin(InstrumentSector, InstrumentSector.instrument_id == Instrument.id)
        .where(
            Instrument.id == instrument_id,
            Instrument.household_id == household_id,
            _askable(),
            InstrumentSector.id.is_(None),
        )
    )
    return found.first() is not None


def _stored(weights: Weights) -> dict[str, str]:
    return {k: str(v.quantize(WEIGHT_STEP)) for k, v in weights.items()}


async def _save(
    session: AsyncSession, instrument_id: uuid.UUID, weights: Weights | None, at: datetime
) -> None:
    """Keep what Yahoo said (nothing on it: `unknown`). A listing deleted since it was asked
    about keeps nothing."""
    values = {"weights": _stored(weights or UNKNOWN), "source": SOURCE, "fetched_at": at}
    stmt = insert(InstrumentSector).values(instrument_id=instrument_id, **values)
    try:
        async with session.begin_nested():
            await session.execute(
                stmt.on_conflict_do_update(
                    constraint="instrument_sector_instrument_uq",
                    set_={**values, "updated_at": func.now()},
                )
            )
    except IntegrityError:
        log.info("sectors not kept: listing gone", extra={"instrument_id": str(instrument_id)})


@dataclass
class Fetched:
    found: int = 0
    # Yahoo answered with nothing on it: kept as unknown.
    none: int = 0
    # Not answered: the row kept (or none) stays.
    failed: int = 0
    # Yahoo said too many: the rest of the run wasn't asked.
    limited: bool = False


async def fetch(
    session: AsyncSession,
    pricing: Pricing,
    household_id: uuid.UUID,
    *,
    named: uuid.UUID | None = None,
    missing_only: bool = False,
) -> Fetched:
    """Ask Yahoo about the household's listings that are due (`_due`), `CONCURRENCY` at once.
    The list is read and its transaction ended before any request goes out; the answers are
    written after, in one short transaction. A lookup that raises something other than a
    source's error fails the call, once every other lookup has ended. Commits."""
    at = now()
    due = await _due(session, household_id, at, named=named, missing_only=missing_only)
    await session.commit()
    out = Fetched()
    answers: list[tuple[uuid.UUID, Weights | None]] = []
    gate = asyncio.Semaphore(CONCURRENCY)

    async def ask(instrument_id: uuid.UUID, listing: Listing) -> None:
        async with gate:
            if out.limited:
                return
            try:
                weights = await pricing.sectors(listing)
            except PriceRateLimited:
                out.limited = True
                out.failed += 1
                return
            except PriceError:
                out.failed += 1
                return
        if weights is None:
            out.none += 1
        else:
            out.found += 1
        answers.append((instrument_id, weights))

    # Every lookup ends before this returns or raises: none outlives the source's client.
    ended = await asyncio.gather(*(ask(i, listing) for i, listing in due), return_exceptions=True)
    for outcome in ended:
        if isinstance(outcome, BaseException):
            raise outcome
    for instrument_id, weights in answers:
        await _save(session, instrument_id, weights, at)
    await session.commit()
    if out.limited:
        log.info("sector lookups stopped: Yahoo said too many", extra={"failed": out.failed})
    return out


async def queue_fetch(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
) -> None:
    """A listing just added or relisted: queue its lookup, unless `investments.fetch_sectors`
    is off, it is a coin or has no Yahoo symbol, something is kept for it, or a lookup of it
    is waiting already. Asks Yahoo nothing: the worker does. Flushes; the caller commits."""
    if not await enabled(settings):
        return
    if not await _waiting(session, household_id, instrument_id):
        return
    waiting = await jobs_service.active_runs_by(session, JOB_NAME, "instrument_id")
    if str(instrument_id) not in waiting:
        await jobs_service.enqueue(session, JOB_NAME, {"instrument_id": str(instrument_id)})
