"""Yahoo Finance: the only module that knows Yahoo's URLs and fields.

Unofficial and keyless. Search is `/v1/finance/search`. Quotes and history both come from
`/v8/finance/chart/{symbol}`, one symbol per request: the batch `/v7/finance/quote` endpoint now
refuses requests without a session cookie and crumb, which the chart endpoint doesn't ask for.
Search results carry no currency, so each one is looked up on the chart endpoint too.
"""

from __future__ import annotations

import asyncio
import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any
from urllib.parse import quote as urlquote

import httpx

from finpanel.modules.investments.pricing._common import (
    TIMEOUT_S,
    body,
    decimal,
    retry_after,
)
from finpanel.modules.investments.pricing.provider import (
    HistoryRow,
    Hit,
    Listing,
    PriceError,
    PriceRateLimited,
    PriceUnavailable,
    Quote,
    in_main_unit,
    main_unit,
    storable,
)
from finpanel.modules.investments.quiet import quiet

HOST = "query2.finance.yahoo.com"
BASE = f"https://{HOST}"
# A search carries an ISIN, a ticker or a name; a chart call the ticker: never logged.
quiet(HOST)
# Yahoo turns away clients that don't look like a browser.
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; finpanel)", "Accept": "application/json"}
SEARCH_RESULTS = 10
# Chart requests in flight at once.
CONCURRENCY = 4
KINDS = {"ETF": "etf", "EQUITY": "stock", "MUTUALFUND": "fund", "CRYPTOCURRENCY": "crypto"}
# Yahoo's market suffix -> Alpha Vantage's. Any other market isn't asked of Alpha Vantage.
AV_SUFFIXES = {"": "", "L": ".LON", "DE": ".DEX", "TO": ".TRT"}
# The kinds Alpha Vantage prices (not indices, currencies or futures).
AV_KINDS = {"etf", "stock", "fund"}
_ISIN = re.compile(r"^[A-Z]{2}[A-Z0-9]{9}[0-9]$")


def _split(yahoo_symbol: str) -> tuple[str, str]:
    """`ABC.DE` -> (`ABC`, `DE`); `XYZ` -> (`XYZ`, ``)."""
    base, dot, suffix = yahoo_symbol.rpartition(".")
    return (base, suffix) if dot and base else (yahoo_symbol, "")


def av_symbol(yahoo_symbol: str, kind: str, raw_currency: str) -> str | None:
    base, suffix = _split(yahoo_symbol)
    if kind not in AV_KINDS or suffix not in AV_SUFFIXES:
        return None
    # Alpha Vantage gives London prices in pence: only a pence listing (GBp) or one in another
    # currency (USD, EUR) can be read back right. A London listing quoted in whole pounds can't.
    if suffix == "L" and raw_currency == "GBP":
        return None
    return base + AV_SUFFIXES[suffix]


def _chart_result(payload: Any) -> dict[str, Any]:
    chart = payload.get("chart") if isinstance(payload, dict) else None
    results = chart.get("result") if isinstance(chart, dict) else None
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        raise PriceUnavailable("Yahoo has no data for this symbol")
    return results[0]


class YahooSource:
    name = "yahoo"

    def __init__(self, *, client: httpx.AsyncClient | None = None) -> None:
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S)
        self._gate = asyncio.Semaphore(CONCURRENCY)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _get(self, path: str, params: dict[str, str | int]) -> Any:
        try:
            async with self._gate:
                response = await self._client.get(
                    BASE + path, params=params, headers=HEADERS, timeout=TIMEOUT_S
                )
        except httpx.HTTPError:
            raise PriceUnavailable("Yahoo did not answer") from None
        if response.status_code == 429:
            raise PriceRateLimited(retry_after(response), "Yahoo answered 429")
        if response.status_code != 200:
            raise PriceUnavailable(f"Yahoo answered {response.status_code}")
        try:
            return body(response)
        except ValueError:
            raise PriceUnavailable("Yahoo sent an answer finpanel can't read") from None

    async def _chart(self, yahoo_symbol: str, params: dict[str, str | int]) -> dict[str, Any]:
        path = f"/v8/finance/chart/{urlquote(yahoo_symbol, safe='')}"
        return _chart_result(await self._get(path, params))

    async def _meta(self, yahoo_symbol: str) -> dict[str, Any]:
        meta = (await self._chart(yahoo_symbol, {"range": "1d", "interval": "1d"})).get("meta")
        if not isinstance(meta, dict):
            raise PriceUnavailable("Yahoo has no quote for this symbol")
        return meta

    # Search

    async def find(self, query: str) -> list[Hit]:
        payload = await self._get(
            "/v1/finance/search",
            {"q": query, "quotesCount": SEARCH_RESULTS, "newsCount": 0, "listsCount": 0},
        )
        items = payload.get("quotes") if isinstance(payload, dict) else None
        cleaned = query.strip().upper()
        isin = cleaned if _ISIN.match(cleaned) else None
        hits: list[Hit] = []
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict) or not isinstance(item.get("symbol"), str):
                continue
            kind = KINDS.get(str(item.get("quoteType")), "other")
            # Crypto is CoinGecko's: Yahoo's coin pairs are left out.
            if kind == "crypto":
                continue
            symbol: str = item["symbol"]
            name = item.get("longname") or item.get("shortname") or symbol
            currency = item.get("currency")
            hits.append(
                Hit(
                    yahoo_symbol=symbol,
                    kind=kind,
                    name=str(name).strip(),
                    exchange=str(item.get("exchange") or ""),
                    isin=isin,
                    currency=currency if isinstance(currency, str) and currency else None,
                )
            )
        return hits

    async def complete(self, hit: Hit) -> Listing | None:
        if hit.currency is not None:
            return self._listing(hit, hit.currency, hit.exchange)
        meta = await self._meta(hit.yahoo_symbol)
        raw_currency = meta.get("currency")
        if not isinstance(raw_currency, str) or not raw_currency:
            # A listing whose currency isn't known can't be valued: leave it out.
            return None
        return self._listing(hit, raw_currency, hit.exchange or str(meta.get("exchangeName") or ""))

    async def search(self, query: str) -> list[Listing]:
        """Every result, each one's currency read (Search results carry none)."""
        hits = await self.find(query)
        outcomes = await asyncio.gather(*(self.complete(h) for h in hits), return_exceptions=True)
        listings: list[Listing] = []
        limited: PriceRateLimited | None = None
        for outcome in outcomes:
            if isinstance(outcome, PriceRateLimited):
                limited = outcome
                continue
            if isinstance(outcome, PriceError):
                continue
            if isinstance(outcome, BaseException):
                raise outcome
            if outcome is not None:
                listings.append(outcome)
        if not listings and limited is not None:
            raise limited
        return listings

    @staticmethod
    def _listing(hit: Hit, raw_currency: str, exchange: str) -> Listing | None:
        try:
            listing = Listing(
                kind=hit.kind,
                name=hit.name,
                symbol=_split(hit.yahoo_symbol)[0],
                exchange=exchange,
                currency=main_unit(raw_currency),
                isin=hit.isin,
                yahoo_symbol=hit.yahoo_symbol,
                av_symbol=av_symbol(hit.yahoo_symbol, hit.kind, raw_currency),
                coingecko_id=None,
            )
        except PriceUnavailable:
            return None
        # One that couldn't be added (`ListingIn`) is left out of the results.
        return storable(listing)

    # Quotes

    async def _quote(self, yahoo_symbol: str) -> Quote:
        meta = await self._meta(yahoo_symbol)
        price = decimal(meta.get("regularMarketPrice"))
        currency = meta.get("currency")
        at = decimal(meta.get("regularMarketTime"))
        if price is None or not isinstance(currency, str) or not currency or at is None:
            raise PriceUnavailable("Yahoo has no quote for this symbol")
        price, currency = in_main_unit(price, currency)
        return Quote(price, currency, datetime.fromtimestamp(int(at), UTC), self.name)

    async def latest(self, listings: list[Listing]) -> dict[Listing, Quote]:
        askable = [listing for listing in listings if listing.yahoo_symbol]
        if not askable:
            raise PriceUnavailable("No listing has a Yahoo symbol")
        outcomes = await asyncio.gather(
            *(self._quote(listing.yahoo_symbol or "") for listing in askable),
            return_exceptions=True,
        )
        quotes: dict[Listing, Quote] = {}
        limited: PriceRateLimited | None = None
        for listing, outcome in zip(askable, outcomes, strict=True):
            if isinstance(outcome, Quote):
                quotes[listing] = outcome
            elif isinstance(outcome, PriceRateLimited):
                limited = outcome
            elif not isinstance(outcome, PriceError):
                raise outcome
        if not quotes and limited is not None:
            raise limited
        return quotes

    # History

    async def history(self, listing: Listing, start: date, end: date) -> list[HistoryRow]:
        if not listing.yahoo_symbol:
            raise PriceUnavailable("This listing has no Yahoo symbol")
        period1 = datetime.combine(start, datetime.min.time(), UTC)
        period2 = datetime.combine(end + timedelta(days=1), datetime.min.time(), UTC)
        result = await self._chart(
            listing.yahoo_symbol,
            {
                "period1": int(period1.timestamp()),
                "period2": int(period2.timestamp()),
                "interval": "1d",
            },
        )
        meta = result.get("meta")
        if not isinstance(meta, dict):
            meta = {}
        currency = meta.get("currency")
        if not isinstance(currency, str) or not currency:
            raise PriceUnavailable("Yahoo sent a price history without a currency")
        offset = decimal(meta.get("gmtoffset")) or Decimal(0)
        stamps = result.get("timestamp")
        indicators = result.get("indicators")
        quotes = indicators.get("quote") if isinstance(indicators, dict) else None
        closes = quotes[0].get("close") if isinstance(quotes, list) and quotes else None
        if not isinstance(stamps, list) or not isinstance(closes, list):
            # No session in the range (a weekend, a holiday).
            return []
        by_day: dict[date, HistoryRow] = {}
        for stamp, close in zip(stamps, closes, strict=False):
            at = decimal(stamp)
            price = decimal(close)
            if at is None or price is None:
                continue
            # The session's day where it trades, not in UTC.
            day = datetime.fromtimestamp(int(at + offset), UTC).date()
            if start <= day <= end:
                value, unit = in_main_unit(price, currency)
                by_day[day] = (day, value, unit)
        return [by_day[day] for day in sorted(by_day)]
