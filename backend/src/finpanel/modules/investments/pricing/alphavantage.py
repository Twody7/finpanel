"""Alpha Vantage: the only module that knows its URL, functions and fields.

It takes its key as a query parameter, so httpx's request line for this host is dropped from
the logs, and no message here quotes a URL. The free tier allows 25 requests a day (counted by
`service.budget_take`) and frowns on bursts, so requests are spaced. Its answers carry no
currency: a price is in the listing's own currency, except London (`.LON`), which Alpha Vantage
gives in pence.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from datetime import time as dtime
from decimal import Decimal
from typing import Any

import httpx

from finpanel.modules.investments.pricing._common import (
    TIMEOUT_S,
    body,
    decimal,
    get,
    retry_after,
)
from finpanel.modules.investments.pricing.provider import (
    HistoryRow,
    Listing,
    PriceRateLimited,
    PriceUnavailable,
    Quote,
)

AV_HOST = "www.alphavantage.co"
URL = f"https://{AV_HOST}/query"
# TIME_SERIES_DAILY's compact output is the last 100 sessions; asking for `full` is only needed
# further back (and may be refused on a free key). 100 sessions span at least 140 days.
COMPACT_DAYS = 130

log = logging.getLogger("finpanel.investments")


class _QuietAlphaVantageRequests(logging.Filter):
    """httpx logs every request line at INFO, and this host's carries the key: never log it."""

    def filter(self, record: logging.LogRecord) -> bool:
        return AV_HOST not in record.getMessage()


# addFilter ignores a filter it already holds, so re-importing this module adds nothing.
_QUIET = _QuietAlphaVantageRequests()
logging.getLogger("httpx").addFilter(_QUIET)
logging.getLogger("httpcore").addFilter(_QUIET)


def _now() -> datetime:
    return datetime.now(UTC)


def _text(payload: dict[str, Any], field: str) -> str | None:
    value = payload.get(field)
    return None if value is None else str(value).lower()


def _refusal(payload: dict[str, Any]) -> None:
    """Raise for a 200 that carries a message instead of prices. Only the limit itself is a
    rate limit (the facade then asks Alpha Vantage nothing more today): a key it refuses, a
    demo key or a premium-only option is not, and neither is any other notice. Never quotes
    the message: its links aside, it can name the key."""
    error = _text(payload, "Error Message")
    if error is not None:
        if "apikey" in error or "invalid or missing" in error:
            log.warning("alpha vantage refused the key")
            raise PriceUnavailable("Alpha Vantage refused the key")
        raise PriceUnavailable("Alpha Vantage does not know this symbol")
    if "Note" in payload:
        raise PriceRateLimited(None, "Alpha Vantage's limit is reached")
    information = _text(payload, "Information")
    if information is None:
        return
    # The daily limit's text also points to the premium plans: it is read first.
    if "rate limit" in information or "requests per day" in information:
        raise PriceRateLimited(None, "Alpha Vantage's limit is reached")
    if "demo" in information or "premium" in information:
        raise PriceUnavailable("Alpha Vantage refused: the key's plan doesn't allow this")
    raise PriceUnavailable("Alpha Vantage sent a notice instead of prices")


def _in_listing_currency(price: Decimal, listing: Listing) -> tuple[Decimal, str]:
    if listing.av_symbol and listing.av_symbol.endswith(".LON") and listing.currency == "GBP":
        return price / 100, "GBP"
    return price, listing.currency


class AlphaVantageSource:
    name = "alpha_vantage"
    # Seconds between two requests: the free tier refuses bursts.
    spacing = 1.2

    def __init__(
        self,
        api_key: str,
        *,
        client: httpx.AsyncClient | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        monotonic: Callable[[], float] = time.monotonic,
        now: Callable[[], datetime] = _now,
    ) -> None:
        self.api_key = api_key
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S)
        self._sleep = sleep
        self._monotonic = monotonic
        self._now = now
        self._last: float | None = None
        self._turn = asyncio.Lock()

    def __repr__(self) -> str:
        return "AlphaVantageSource(api_key=<redacted>)"

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _get(self, params: dict[str, str]) -> dict[str, Any]:
        async with self._turn:
            if self._last is not None:
                wait = self.spacing - (self._monotonic() - self._last)
                if wait > 0:
                    await self._sleep(wait)
            self._last = self._monotonic()
            try:
                response = await get(
                    self._client, URL, params={**params, "apikey": self.api_key}, timeout=TIMEOUT_S
                )
            except httpx.HTTPError:
                # The type only: an httpx error's text carries the URL, and the URL the key.
                raise PriceUnavailable("Alpha Vantage did not answer") from None
        if response.status_code == 429:
            raise PriceRateLimited(retry_after(response), "Alpha Vantage answered 429")
        if response.status_code != 200:
            raise PriceUnavailable(f"Alpha Vantage answered {response.status_code}")
        try:
            payload = body(response)
        except ValueError:
            raise PriceUnavailable("Alpha Vantage sent an answer finpanel can't read") from None
        if not isinstance(payload, dict):
            raise PriceUnavailable("Alpha Vantage sent an answer finpanel can't read")
        _refusal(payload)
        return payload

    async def search(self, query: str) -> list[Listing]:
        # Listings come from Yahoo and CoinGecko; Alpha Vantage only prices them.
        return []

    async def _quote(self, listing: Listing, symbol: str) -> Quote:
        payload = await self._get({"function": "GLOBAL_QUOTE", "symbol": symbol})
        quote = payload.get("Global Quote")
        if not isinstance(quote, dict):
            raise PriceUnavailable("Alpha Vantage has no quote for this symbol")
        price = decimal(quote.get("05. price"))
        try:
            day = date.fromisoformat(str(quote.get("07. latest trading day")))
        except ValueError:
            day = None
        if price is None or day is None:
            raise PriceUnavailable("Alpha Vantage has no quote for this symbol")
        price, currency = _in_listing_currency(price, listing)
        # Only the session's day is given: the price is known as of its end, or now if sooner.
        as_of = min(self._now(), datetime.combine(day, dtime(23, 59, 59), UTC))
        return Quote(price, currency, as_of, self.name)

    async def latest(self, listings: list[Listing]) -> dict[Listing, Quote]:
        askable = [listing for listing in listings if listing.av_symbol]
        if not askable:
            raise PriceUnavailable("No listing has an Alpha Vantage symbol")
        quotes: dict[Listing, Quote] = {}
        for listing in askable:
            try:
                quotes[listing] = await self._quote(listing, listing.av_symbol or "")
            except PriceRateLimited:
                # The day's limit is shared: nothing further would be answered either.
                if not quotes:
                    raise
                break
            except PriceUnavailable:
                continue
        return quotes

    async def history(self, listing: Listing, start: date, end: date) -> list[HistoryRow]:
        if not listing.av_symbol:
            raise PriceUnavailable("This listing has no Alpha Vantage symbol")
        recent = (self._now().date() - start).days <= COMPACT_DAYS
        payload = await self._get(
            {
                "function": "TIME_SERIES_DAILY",
                "symbol": listing.av_symbol,
                "outputsize": "compact" if recent else "full",
            }
        )
        series = payload.get("Time Series (Daily)")
        if not isinstance(series, dict):
            raise PriceUnavailable("Alpha Vantage has no price history for this symbol")
        rows: list[HistoryRow] = []
        for key, values in series.items():
            try:
                day = date.fromisoformat(key)
            except ValueError:
                continue
            close = decimal(values.get("4. close")) if isinstance(values, dict) else None
            if close is None or not start <= day <= end:
                continue
            price, currency = _in_listing_currency(close, listing)
            rows.append((day, price, currency))
        return sorted(rows)
