"""Instruments: what can be held and priced, one row per listing a household uses."""

from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.investments.models import Instrument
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
