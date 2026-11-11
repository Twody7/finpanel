"""The port finpanel prices listings through, and the plain data it exchanges.

Nothing here knows a provider exists: each adapter (`yahoo.py`, `alphavantage.py`,
`coingecko.py`) is the only file that knows its provider's URLs, fields and units. Tests drive
the fakes in tests/modules/investments/conftest.py, never the network.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import date, datetime
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Protocol

# A day's closing price and its currency.
HistoryRow = tuple[date, Decimal, str]


class PriceError(Exception):
    """Base for every failure a source reports. Messages carry status codes only: never a URL
    (Alpha Vantage's carries the key) and never a response body."""


class PriceUnavailable(PriceError):  # noqa: N818
    """The source can't price this: unknown symbol, no data, an error answer or no answer."""


class PriceRateLimited(PriceError):  # noqa: N818
    """The source's limit is reached for now; `retry_after` is in seconds when it said."""

    def __init__(
        self, retry_after: int | None, message: str = "The price source's limit is reached"
    ) -> None:
        super().__init__(message)
        self.retry_after = retry_after


# Markets that quote in a currency's hundredth: London's pence (GBp, GBX), Johannesburg's
# cents (ZAc) and Tel Aviv's agorot (ILA). finpanel keeps prices in the main unit.
MINOR_UNITS = {"GBp": "GBP", "GBX": "GBP", "GBx": "GBP", "ZAc": "ZAR", "ZAC": "ZAR", "ILA": "ILS"}


def main_unit(currency: str) -> str:
    return MINOR_UNITS.get(currency, currency.upper())


def in_main_unit(price: Decimal, currency: str) -> tuple[Decimal, str]:
    """A price in pence (GBp, GBX) is divided by 100 and said in GBP; likewise ZAc, ILA."""
    if currency in MINOR_UNITS:
        return price / 100, MINOR_UNITS[currency]
    return price, currency.upper()


KINDS = frozenset({"etf", "stock", "fund", "crypto", "other"})
_CURRENCY = re.compile(r"^[A-Z]{3}$")
# What finpanel stores of a listing (`schemas.ListingIn`, the `instrument` columns).
NAME_MAX, SYMBOL_MAX, EXCHANGE_MAX, PROVIDER_SYMBOL_MAX, COINGECKO_ID_MAX = 140, 32, 32, 40, 80


@dataclass(frozen=True)
class Listing:
    """One instrument on one market, with what each provider needs to price it. A kind or a
    currency finpanel can't keep is refused here (`PriceUnavailable`), so an adapter that
    builds one from a provider's answer leaves it out as it would any unusable answer."""

    kind: str  # etf | stock | fund | crypto | other
    name: str
    symbol: str
    exchange: str
    # The currency prices are kept in: pence listings are pounds (adapters divide by 100).
    currency: str
    isin: str | None = None
    yahoo_symbol: str | None = None
    # None when Alpha Vantage has no symbol for this market, so it is never asked.
    av_symbol: str | None = None
    coingecko_id: str | None = None

    def __post_init__(self) -> None:
        if self.kind not in KINDS:
            raise PriceUnavailable("The source sent a kind of listing finpanel doesn't know")
        if not _CURRENCY.match(self.currency):
            raise PriceUnavailable("The source sent a currency finpanel can't read")


def storable(listing: Listing) -> Listing | None:
    """The listing as finpanel can store it: its name trimmed to what fits, or None when a
    field that identifies it doesn't fit (or is empty)."""
    name = listing.name.strip()[:NAME_MAX].strip()
    fits = (
        name
        and 0 < len(listing.symbol) <= SYMBOL_MAX
        and 0 < len(listing.exchange) <= EXCHANGE_MAX
        and all(
            value is None or 0 < len(value) <= PROVIDER_SYMBOL_MAX
            for value in (listing.yahoo_symbol, listing.av_symbol)
        )
        and (listing.coingecko_id is None or 0 < len(listing.coingecko_id) <= COINGECKO_ID_MAX)
    )
    if not fits:
        return None
    return listing if name == listing.name else replace(listing, name=name)


# Prices are stored as Numeric(28, 10): this is the smallest step a stored price has.
PRICE_STEP = Decimal("1e-10")


def is_price(value: Decimal) -> bool:
    """Whether `value` stores as a price: above zero once rounded to the column's 10 places
    (a coin quoted at 4e-11 would store as 0, which the table refuses)."""
    if value <= 0:
        return False
    # Only a value under 1 can round to nothing; quantizing a huge one would overflow.
    return value >= 1 or value.quantize(PRICE_STEP) != 0


@dataclass(frozen=True)
class Quote:
    """A price as a source gave it. One that is no price (not a finite Decimal that stays above
    zero at the stored precision, `is_price`) or whose time has no zone is refused here
    (`PriceUnavailable`)."""

    price: Decimal
    currency: str
    as_of: datetime
    provider: str

    def __post_init__(self) -> None:
        if (
            not isinstance(self.price, Decimal)
            or not self.price.is_finite()
            or not is_price(self.price)
        ):
            raise PriceUnavailable("The source sent a price finpanel can't use")
        if self.as_of.tzinfo is None or self.as_of.utcoffset() is None:
            raise PriceUnavailable("The source sent a time without a zone")


@dataclass(frozen=True)
class Hit:
    """A search result before its currency is read: enough to order and match it. Making it a
    `Listing` may take one more request (`ListingSource.complete`)."""

    yahoo_symbol: str
    kind: str
    # The long name, else the short one.
    name: str
    # The source's code; empty when the search didn't say (the chart read does).
    exchange: str
    # Set when the query was this ISIN.
    isin: str | None
    # The currency as the search gave it (pence as GBp); None: the chart read gives it.
    currency: str | None = None


# The sectors the split by sector names: GICS's eleven, then every coin (`crypto`), the part of
# a fund that isn't shares (`bonds_cash`: its bonds, cash and anything else) and no data
# (`unknown`). In this order wherever two weigh the same.
SECTORS = (
    "technology",
    "health_care",
    "financials",
    "consumer_discretionary",
    "consumer_staples",
    "communication_services",
    "industrials",
    "energy",
    "materials",
    "utilities",
    "real_estate",
    "crypto",
    "bonds_cash",
    "unknown",
)
# A listing's spread across `SECTORS`: fractions above zero, to six places, adding up to one.
Weights = dict[str, Decimal]
WEIGHT_STEP = Decimal("0.000001")


def exact_weights(raw: Mapping[str, Decimal]) -> Weights | None:
    """`raw` as fractions of its own total, each to six places, the rounding's remainder on the
    largest so they add up to exactly one; none that round to nothing. None when nothing in
    `raw` is above zero. Keys outside `SECTORS` are left out."""
    kept = {k: v for k, v in raw.items() if k in SECTORS and v > 0}
    total = sum(kept.values(), Decimal(0))
    if total <= 0:
        return None
    out = {k: (v / total).quantize(WEIGHT_STEP, ROUND_HALF_EVEN) for k, v in kept.items()}
    out = {k: v for k, v in out.items() if v > 0}
    if not out:
        return None
    largest = max(out, key=lambda k: (out[k], -SECTORS.index(k)))
    out[largest] += Decimal(1) - sum(out.values(), Decimal(0))
    return out


class PriceSource(Protocol):
    # Recorded on each quote (`Quote.provider`) and in logs.
    name: str

    async def search(self, query: str) -> list[Listing]: ...

    async def latest(self, listings: list[Listing]) -> dict[Listing, Quote]:
        """Quotes for what it could price; the rest is left out. Raises only when nothing could
        be asked (no listing it can price, or a limit hit before any answer)."""
        ...

    async def history(self, listing: Listing, start: date, end: date) -> list[HistoryRow]:
        """Daily closes from `start` to `end`, both included, oldest first."""
        ...

    async def aclose(self) -> None: ...


class CoinSource(PriceSource, Protocol):
    """A source that can find a coin by its ticker alone (an exchange's asset code)."""

    async def find_coins(self, symbol: str) -> list[Listing]:
        """The coins listed under exactly this ticker, the highest market cap first."""
        ...


class ProfileSource(Protocol):
    async def sectors(self, listing: Listing) -> Weights | None:
        """How the listing spreads across `SECTORS` (`exact_weights`): a share all in its own,
        a fund by its holdings. None when the source answered and has nothing on it; raises
        `PriceError` when it didn't answer."""
        ...


class ListingSource(PriceSource, Protocol):
    """A source that can search in two steps, so a caller decides which results are worth a
    second request (a broker import's preview, Ruling 87)."""

    async def find(self, query: str) -> list[Hit]:
        """One search request: its results, without reading anything more."""
        ...

    async def complete(self, hit: Hit) -> Listing | None:
        """The result as a listing: its currency read when the search didn't give it. None
        when it can't be one finpanel can value or store."""
        ...


class StockSource(ListingSource, ProfileSource, Protocol):
    """Yahoo: listings, their prices, and their sectors."""
