"""Instruments: what can be held and priced, one row per listing a household uses."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import delete, exists, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments.models import Holding, Instrument, LedgerEntry
from finpanel.modules.investments.pricing.provider import Listing


async def get_or_create_instrument(
    session: AsyncSession, household_id: uuid.UUID, listing: Listing
) -> Instrument:
    """The household's instrument for this listing, created on first use. Idempotent on the
    unique key (kind, symbol, exchange, CoinGecko id), also when two requests race to create
    it: two coins sharing a ticker are two instruments."""
    stmt = (
        insert(Instrument)
        .values(
            household_id=household_id,
            kind=listing.kind,
            name=listing.name[:140],
            symbol=listing.symbol,
            exchange=listing.exchange,
            currency=listing.currency,
            isin=listing.isin,
            yahoo_symbol=listing.yahoo_symbol,
            av_symbol=listing.av_symbol,
            coingecko_id=listing.coingecko_id,
        )
        .on_conflict_do_nothing(constraint="instrument_symbol_uq")
    )
    await session.execute(stmt)
    return (
        await session.execute(
            select(Instrument)
            .where(
                Instrument.household_id == household_id,
                Instrument.kind == listing.kind,
                Instrument.symbol == listing.symbol,
                Instrument.exchange == listing.exchange,
                Instrument.coingecko_id.is_not_distinct_from(listing.coingecko_id),
            )
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


def listing_of(instrument: Instrument) -> Listing:
    """The provider-facing description of a stored instrument."""
    return Listing(
        kind=instrument.kind,
        name=instrument.name,
        symbol=instrument.symbol,
        exchange=instrument.exchange,
        currency=instrument.currency,
        isin=instrument.isin,
        yahoo_symbol=instrument.yahoo_symbol,
        av_symbol=instrument.av_symbol,
        coingecko_id=instrument.coingecko_id,
    )


async def prune_unused(session: AsyncSession, household_id: uuid.UUID, before: datetime) -> int:
    """Delete the household's instruments created before `before` that nothing has an entry in
    and Kraken doesn't hold: a listing picked in Record a buy and never bought (it is created
    on pick, to be priced for the preview), or one whose every entry was deleted. Their prices
    and empty holdings go with them. Returns how many."""
    entries = (
        select(LedgerEntry.id)
        .join(Holding, Holding.id == LedgerEntry.holding_id)
        .where(Holding.instrument_id == Instrument.id)
    )
    at_kraken = select(Holding.id).where(
        Holding.instrument_id == Instrument.id, Holding.source == "exchange"
    )
    result = await session.execute(
        delete(Instrument)
        .where(
            Instrument.household_id == household_id,
            Instrument.created_at < before,
            ~exists(entries),
            ~exists(at_kraken),
        )
        .execution_options(synchronize_session=False)
    )
    return int(getattr(result, "rowcount", 0) or 0)
