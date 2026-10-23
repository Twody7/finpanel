"""The port finpanel prices listings through, and the plain data it exchanges.

Nothing here knows a provider exists: each adapter (`yahoo.py`, `alphavantage.py`,
`coingecko.py`) is the only file that knows its provider's URLs, fields and units. Tests drive
the fakes in tests/modules/investments/conftest.py, never the network.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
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


@dataclass(frozen=True)
class Listing:
    """One instrument on one market, with what each provider needs to price it."""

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


@dataclass(frozen=True)
class Quote:
    price: Decimal
    currency: str
    as_of: datetime
    provider: str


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
