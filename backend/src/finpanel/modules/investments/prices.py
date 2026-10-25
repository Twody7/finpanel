"""Stored prices: refreshing them, reading the latest or one day's, and when one is stale.

Two kinds of row share the `price` table: intraday quotes (`is_close=False`, the day's latest
replaces its earlier ones) and daily closes (`is_close=True`, from `fetch_history`).
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments.instruments import listing_of
from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry, Price
from finpanel.modules.investments.pricing.provider import Listing, is_price
from finpanel.modules.investments.pricing.service import Pricing

STALE_AFTER = {"crypto": timedelta(hours=6), "default": timedelta(days=4)}


@dataclass(frozen=True)
class PriceRow:
    price: Decimal
    currency: str
    as_of: datetime
    day: date
    provider: str
    is_close: bool


@dataclass(frozen=True)
class RefreshResult:
    refreshed: int
    # Asked for, no answer, and an older price is kept: a source that may answer next time.
    failed: int
    # Asked for, no answer, and never priced: not a failure of this run, the page names it.
    unpriced: int = 0


def is_stale(kind: str, as_of: datetime, now: datetime) -> bool:
    return now - as_of > STALE_AFTER.get(kind, STALE_AFTER["default"])


def _row(price: Price) -> PriceRow:
    return PriceRow(
        price.price, price.currency, price.as_of, price.day, price.provider, price.is_close
    )


async def latest_prices(
    session: AsyncSession, instrument_ids: Iterable[uuid.UUID]
) -> dict[uuid.UUID, PriceRow]:
    """Each instrument's newest price by `as_of`; instruments with none are left out."""
    ids = list(instrument_ids)
    if not ids:
        return {}
    rows = (
        await session.execute(
            select(Price)
            .where(Price.instrument_id.in_(ids))
            .order_by(Price.instrument_id, Price.as_of.desc())
            .distinct(Price.instrument_id)
        )
    ).scalars()
    return {price.instrument_id: _row(price) for price in rows}


async def price_on(session: AsyncSession, instrument_id: uuid.UUID, day: date) -> PriceRow | None:
    """The newest price with `day <=` the given day; on its day a close beats an intraday quote."""
    price = (
        await session.execute(
            select(Price)
            .where(Price.instrument_id == instrument_id, Price.day <= day)
            .order_by(Price.day.desc(), Price.is_close.desc(), Price.as_of.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return None if price is None else _row(price)


# How far before a price the one it moved from may be: a weekend and a holiday or two. An
# older one is no day's move.
DAY_MOVE_LOOKBACK = timedelta(days=7)
PERCENT = Decimal("0.01")


async def days_before(
    session: AsyncSession, latest: Mapping[uuid.UUID, PriceRow]
) -> dict[uuid.UUID, PriceRow]:
    """For each instrument's latest price, the price `price_on` reads for the calendar day
    before that price's day (Ruling 45), when it is at most `DAY_MOVE_LOOKBACK` older and in
    the same currency. Instruments without one are left out. One query, each instrument's rows
    read from its own week only: a line priced long ago never widens what the others read."""
    if not latest:
        return {}
    windows = [
        and_(
            Price.instrument_id == instrument_id,
            Price.day >= row.day - DAY_MOVE_LOOKBACK,
            Price.day < row.day,
        )
        for instrument_id, row in latest.items()
    ]
    rows = (await session.execute(select(Price).where(or_(*windows)))).scalars()
    found: dict[uuid.UUID, Price] = {}
    for price in rows:
        if price.currency != latest[price.instrument_id].currency:
            continue
        held = found.get(price.instrument_id)
        if held is None or _preferred(price) > _preferred(held):
            found[price.instrument_id] = price
    return {instrument_id: _row(price) for instrument_id, price in found.items()}


def day_move(now: PriceRow, before: PriceRow | None) -> Decimal | None:
    """`now` against `before`, in percent (2 decimals); None without `before`."""
    if before is None:
        return None
    return ((now.price - before.price) * 100 / before.price).quantize(PERCENT)


def _preferred(price: Price) -> tuple[date, bool, datetime]:
    # `price_on`'s order: the newest day; on its day a close, then the latest quote.
    return (price.day, price.is_close, price.as_of)


async def prices_between(
    session: AsyncSession, instrument_ids: Iterable[uuid.UUID], start: date, end: date
) -> dict[tuple[uuid.UUID, date], PriceRow | None]:
    """`price_on` for every instrument and every day from `start` to `end`, in two queries:
    what a run of days reads, instead of one query per instrument and day."""
    ids = list(instrument_ids)
    if not ids or start > end:
        return {}
    before = (
        await session.execute(
            select(Price)
            .where(Price.instrument_id.in_(ids), Price.day < start)
            .order_by(
                Price.instrument_id, Price.day.desc(), Price.is_close.desc(), Price.as_of.desc()
            )
            .distinct(Price.instrument_id)
        )
    ).scalars()
    within = (
        await session.execute(
            select(Price).where(Price.instrument_id.in_(ids), Price.day.between(start, end))
        )
    ).scalars()
    best: dict[uuid.UUID, dict[date, Price]] = {i: {} for i in ids}
    for price in [*before, *within]:
        held = best[price.instrument_id].get(price.day)
        if held is None or _preferred(price) > _preferred(held):
            best[price.instrument_id][price.day] = price
    found: dict[tuple[uuid.UUID, date], PriceRow | None] = {}
    for instrument_id, by_day in best.items():
        days = sorted(by_day)
        i, current = 0, None
        day = start
        while day <= end:
            while i < len(days) and days[i] <= day:
                current = _row(by_day[days[i]])
                i += 1
            found[(instrument_id, day)] = current
            day += timedelta(days=1)
    return found


async def _upsert(session: AsyncSession, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    stmt = insert(Price).values(rows)
    stmt = stmt.on_conflict_do_update(
        constraint="price_instrument_day_uq",
        set_={
            "as_of": stmt.excluded.as_of,
            "price": stmt.excluded.price,
            "currency": stmt.excluded.currency,
            "provider": stmt.excluded.provider,
            "updated_at": func.now(),
        },
    )
    await session.execute(stmt)


async def newest_fetch(
    session: AsyncSession, household_id: uuid.UUID, *, exclude_kind: str
) -> datetime | None:
    """When the household's newest quote (not of `exclude_kind`) was stored: refreshes alone
    write intraday rows, and each write stamps `updated_at`. None with no quote at all."""
    return (
        await session.execute(
            select(func.max(Price.updated_at))
            .join(Instrument, Instrument.id == Price.instrument_id)
            .where(
                Instrument.household_id == household_id,
                Instrument.kind != exclude_kind,
                Price.is_close.is_(False),
            )
        )
    ).scalar_one()


async def refresh(
    session: AsyncSession,
    svc: Pricing,
    household_id: uuid.UUID,
    *,
    kinds: set[str] | None = None,
    instrument_ids: Iterable[uuid.UUID] | None = None,
) -> RefreshResult:
    """Ask for the latest price of the household's instruments (of `kinds`, or all) and store
    what came back as intraday rows. Only instruments something holds units of are asked for:
    one added and never held (a buy that was cancelled), or sold out everywhere, would spend
    Alpha Vantage's 25 a day for nothing. A Kraken holding counts as held (its units come from
    Kraken, not the ledger); units dated tomorrow count too.
    `instrument_ids` asks for exactly those instead, held or not (a listing just added is
    priced at once). An instrument the sources couldn't price keeps its old row and counts as
    failed, or as unpriced when it never had one; the rest is kept either way. Flushes; the
    caller commits."""
    query = select(Instrument).where(Instrument.household_id == household_id)
    if kinds is not None:
        query = query.where(Instrument.kind.in_(kinds))
    if instrument_ids is not None:
        query = query.where(Instrument.id.in_(list(instrument_ids)))
    else:
        held = (
            select(Holding.instrument_id)
            .outerjoin(LedgerEntry, LedgerEntry.holding_id == Holding.id)
            .group_by(Holding.id)
            .having(
                or_(
                    func.bool_or(Holding.source == "exchange"),
                    func.coalesce(func.sum(LedgerEntry.units), 0) != 0,
                )
            )
        )
        query = query.where(Instrument.id.in_(held))
    # In the order they were added: which ones a provider's daily limit leaves out is stable.
    found = list(
        (await session.execute(query.order_by(Instrument.created_at, Instrument.id))).scalars()
    )
    if not found:
        return RefreshResult(0, 0)
    by_listing: dict[Listing, Instrument] = {listing_of(i): i for i in found}
    quotes = await svc.latest(list(by_listing))
    rows = [
        {
            "instrument_id": by_listing[item].id,
            "as_of": quote.as_of,
            "day": quote.as_of.astimezone(UTC).date(),
            "price": quote.price,
            "currency": quote.currency,
            "provider": quote.provider,
            "is_close": False,
        }
        for item, quote in quotes.items()
        if item in by_listing
    ]
    await _upsert(session, rows)
    missed = [i.id for item, i in by_listing.items() if item not in quotes]
    ever = (
        set(
            (
                await session.execute(
                    select(Price.instrument_id).where(Price.instrument_id.in_(missed)).distinct()
                )
            ).scalars()
        )
        if missed
        else set()
    )
    return RefreshResult(
        refreshed=len(rows),
        failed=len(ever),
        unpriced=len(missed) - len(ever),
    )


async def fetch_history(
    session: AsyncSession, svc: Pricing, instrument: Instrument, start: date
) -> int:
    """Store the daily closes from `start` to yesterday; returns how many rows. Raises what
    `Pricing.history` raises when no source could answer.

    Never today's: its bar is still moving, and stored as a close it would beat every later
    quote that day (`price_on` prefers a close on its day). Today is the refresh's."""
    now = datetime.now(UTC)
    yesterday = now.date() - timedelta(days=1)
    if start > yesterday:
        return 0
    history = await svc.history(listing_of(instrument), start, yesterday)
    rows = [
        {
            "instrument_id": instrument.id,
            "as_of": datetime.combine(day, time(23, 59, 59), UTC),
            "day": day,
            "price": price,
            "currency": currency,
            "provider": "history",
            "is_close": True,
        }
        for day, price, currency in history
        # A close of nothing, or one that rounds to nothing at the stored precision, is no
        # price (the table refuses it): that day is left out, never the whole fetch.
        if day <= yesterday and is_price(price)
    ]
    await _upsert(session, rows)
    return len(rows)
