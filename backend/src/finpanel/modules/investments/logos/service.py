"""Listings' logos: which source finds which, when they are fetched, and what is kept.

- **Sources.** A coin's logo is CoinGecko's (`coingecko.py`); a stock's, an ETF's or a fund's
  is Financial Modeling Prep's, by its ticker (`fmp.py`). `FACTORY` builds them; tests set it
  to fakes, so nothing in the suite reaches either.
- **When.** Once a listing is added (`fetch_now`, after its price: never failing the request)
  and in the daily snapshot run for any listing still without one (`fetch_missing`). With the
  setting `investments.fetch_logos` off, neither asks anything; the logos already kept are
  still served.
- **What is kept.** One row per instrument (`instrument_logo`): the image, or that the source
  has none, asked again no sooner than `RETRY_AFTER`. A source that didn't answer keeps no row:
  the next run asks again.
"""

from __future__ import annotations

import hashlib
import logging
import uuid
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from types import TracebackType
from typing import Any, Final

from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments.logos.coingecko import CoinGeckoLogos
from finpanel.modules.investments.logos.fmp import FmpLogos
from finpanel.modules.investments.logos.provider import (
    Image,
    LogoError,
    LogoSource,
    LogoTarget,
)
from finpanel.modules.investments.models import Instrument, InstrumentLogo
from finpanel.modules.investments.pricing.service import CG_KEY
from finpanel.modules.settings.service import SettingsService

log = logging.getLogger("finpanel.investments")

ENABLED_KEY: Final = "investments.fetch_logos"
# A source with no logo for a listing is asked again no sooner than this.
RETRY_AFTER = timedelta(days=30)
# Listings asked for in one daily run, at most: the rest wait for the next.
PER_RUN = 50


def now() -> datetime:
    """Tests patch this."""
    return datetime.now(UTC)


class Logos:
    """The sources behind one facade: a coin asks CoinGecko, anything else FMP."""

    def __init__(self, *, coins: LogoSource, stocks: LogoSource) -> None:
        self.coins = coins
        self.stocks = stocks

    async def __aenter__(self) -> Logos:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.coins.aclose()
        await self.stocks.aclose()

    def source(self, target: LogoTarget) -> LogoSource:
        return self.coins if target.kind == "crypto" else self.stocks

    async def logo(self, target: LogoTarget) -> Image | None:
        return await self.source(target).logo(target)


def _key(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


async def build_logos(settings: SettingsService) -> Logos:
    return Logos(coins=CoinGeckoLogos(_key(await settings.get(CG_KEY))), stocks=FmpLogos())


# How every caller builds its logo sources. The test suite swaps in fakes here
# (tests/modules/investments/conftest.py, autouse).
FACTORY: Callable[[SettingsService], Awaitable[Logos]] = build_logos


async def enabled(settings: SettingsService) -> bool:
    return (await settings.get(ENABLED_KEY)) is not False


def target_of(instrument: Instrument) -> LogoTarget:
    return LogoTarget(
        kind=instrument.kind,
        symbol=instrument.symbol,
        yahoo_symbol=instrument.yahoo_symbol,
        coingecko_id=instrument.coingecko_id,
    )


def etag_of(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


# Reading


async def kept(session: AsyncSession, instrument_ids: Sequence[uuid.UUID]) -> set[uuid.UUID]:
    """Which of these instruments have a logo kept."""
    if not instrument_ids:
        return set()
    rows = await session.execute(
        select(InstrumentLogo.instrument_id).where(
            InstrumentLogo.instrument_id.in_(instrument_ids), InstrumentLogo.content.is_not(None)
        )
    )
    return set(rows.scalars())


@dataclass(frozen=True)
class Stored:
    content: bytes
    content_type: str
    etag: str


async def stored(
    session: AsyncSession, household_id: uuid.UUID, instrument_id: uuid.UUID
) -> Stored | None:
    """The instrument's logo, if it is this household's and one is kept. Another household's
    instrument gets the same answer as one with no logo: it proves nothing."""
    row = (
        await session.execute(
            select(InstrumentLogo.content, InstrumentLogo.content_type, InstrumentLogo.etag)
            .join(Instrument, Instrument.id == InstrumentLogo.instrument_id)
            .where(
                InstrumentLogo.instrument_id == instrument_id,
                Instrument.household_id == household_id,
                InstrumentLogo.content.is_not(None),
            )
        )
    ).one_or_none()
    if row is None or row.content is None or row.content_type is None or row.etag is None:
        return None
    return Stored(row.content, row.content_type, row.etag)


async def _due(
    session: AsyncSession,
    household_id: uuid.UUID,
    at: datetime,
    *,
    limit: int = PER_RUN,
    only: uuid.UUID | None = None,
) -> list[tuple[uuid.UUID, LogoTarget]]:
    """The household's instruments (or just `only`) with no logo row, or whose source had none
    and may be asked again; the oldest first. Read as plain values, so they outlive the
    transaction."""
    query = (
        select(Instrument)
        .outerjoin(InstrumentLogo, InstrumentLogo.instrument_id == Instrument.id)
        .where(
            Instrument.household_id == household_id,
            or_(
                InstrumentLogo.id.is_(None),
                (InstrumentLogo.content.is_(None)) & (InstrumentLogo.retry_after <= at),
            ),
        )
        .order_by(Instrument.created_at, Instrument.id)
        .limit(limit)
    )
    if only is not None:
        query = query.where(Instrument.id == only)
    return [(i.id, target_of(i)) for i in (await session.execute(query)).scalars()]


# Writing


async def _save(
    session: AsyncSession, instrument_id: uuid.UUID, image: Image | None, at: datetime
) -> None:
    """Keep the image, or that there is none until `RETRY_AFTER` from now. An instrument
    deleted since it was asked for keeps nothing."""
    values: dict[str, Any] = {
        "content": None if image is None else image.content,
        "content_type": None if image is None else image.content_type,
        "etag": None if image is None else etag_of(image.content),
        "fetched_at": at,
        "retry_after": at + RETRY_AFTER if image is None else None,
    }
    stmt = insert(InstrumentLogo).values(instrument_id=instrument_id, **values)
    try:
        async with session.begin_nested():
            await session.execute(
                stmt.on_conflict_do_update(constraint="instrument_logo_instrument_uq", set_=values)
            )
    except IntegrityError:
        log.info("logo not kept: listing gone", extra={"instrument_id": str(instrument_id)})


@dataclass
class Fetched:
    found: int = 0
    none: int = 0
    # Sources that didn't answer: asked again on the next run.
    failed: int = 0


async def _fetch(
    logos: Logos, instrument_id: uuid.UUID, target: LogoTarget, out: Fetched
) -> tuple[bool, Image | None]:
    """Ask the instrument's source; (False, None) when it didn't answer."""
    try:
        image = await logos.logo(target)
    except LogoError as exc:
        out.failed += 1
        # The type and source only: messages carry a status code at most.
        log.info(
            "logo source unavailable",
            extra={
                "instrument_id": str(instrument_id),
                "provider": logos.source(target).name,
                "error": type(exc).__name__,
            },
        )
        return False, None
    if image is None:
        out.none += 1
    else:
        out.found += 1
    return True, image


async def fetch_missing(
    session: AsyncSession, logos: Logos, household_id: uuid.UUID, *, limit: int = PER_RUN
) -> Fetched:
    """Ask for the logos the household's listings are still without (`_due`). The list is read
    and its transaction ended before any request goes out; what was found is written after, in
    one short transaction. Commits."""
    at = now()
    due = await _due(session, household_id, at, limit=limit)
    await session.commit()
    out = Fetched()
    answers: list[tuple[uuid.UUID, Image | None]] = []
    for instrument_id, target in due:
        answered, image = await _fetch(logos, instrument_id, target, out)
        if answered:
            answers.append((instrument_id, image))
    for instrument_id, image in answers:
        await _save(session, instrument_id, image, at)
    await session.commit()
    return out


async def fetch_now(
    session: AsyncSession,
    settings: SettingsService,
    household_id: uuid.UUID,
    instrument_id: uuid.UUID,
) -> bool:
    """A listing just added: ask for its logo at once, unless one is kept, its source said it
    has none less than `RETRY_AFTER` ago, or `investments.fetch_logos` is off. Whether a logo
    is kept afterwards. Never fails the caller: a logo is decoration. Commits."""
    try:
        if not await enabled(settings):
            return bool(await kept(session, [instrument_id]))
        due = await _due(session, household_id, now(), only=instrument_id)
        if due:
            await session.commit()
            async with await FACTORY(settings) as logos:
                answered, image = await _fetch(logos, *due[0], Fetched())
            if answered:
                await _save(session, instrument_id, image, now())
            await session.commit()
        return bool(await kept(session, [instrument_id]))
    except Exception as exc:  # a logo never fails adding a listing
        log.warning(
            "logo on add failed",
            extra={"instrument_id": str(instrument_id), "error": type(exc).__name__},
        )
        await session.rollback()
        return False
