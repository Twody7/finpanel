"""Yahoo Finance: the only module that knows Yahoo's URLs and fields.

Unofficial and keyless. Search is `/v1/finance/search`. Quotes and history both come from
`/v8/finance/chart/{symbol}`, one symbol per request: the batch `/v7/finance/quote` endpoint now
refuses requests without a session cookie and crumb, which the chart endpoint doesn't ask for.
Search results carry no currency, so each one is looked up on the chart endpoint too.

Sectors come from `/v10/finance/quoteSummary/{symbol}?modules=assetProfile,topHoldings` on
query1, which does want a session: a cookie from fc.yahoo.com, then a crumb for it from
`/v1/test/getcrumb`, sent as `crumb=` in the query string. Both live on a client of their own,
so price and search calls never carry the cookie; the crumb is kept for the source's life and
fetched again once when Yahoo refuses it (401). A share is all in its `assetProfile.sector`; a
fund is its `topHoldings.sectorWeightings` (the shares part) scaled by its `stockPosition`,
the rest being bonds, cash and anything else (`bonds_cash`).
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
    get,
    moment,
    retry_after,
)
from finpanel.modules.investments.pricing.provider import (
    SECTORS,
    HistoryRow,
    Hit,
    Listing,
    PriceError,
    PriceRateLimited,
    PriceUnavailable,
    Quote,
    Weights,
    exact_weights,
    in_main_unit,
    main_unit,
    storable,
)
from finpanel.modules.investments.quiet import quiet

HOST = "query2.finance.yahoo.com"
BASE = f"https://{HOST}"
# Sectors: the session cookie's host, and the crumb's and quoteSummary's.
COOKIE_HOST = "fc.yahoo.com"
SUMMARY_HOST = "query1.finance.yahoo.com"
SUMMARY_BASE = f"https://{SUMMARY_HOST}"
# A search carries an ISIN, a ticker or a name; a chart or quoteSummary call the ticker, and
# quoteSummary's the crumb too: never logged.
quiet(HOST, COOKIE_HOST, SUMMARY_HOST)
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
BOTH_MODULES = "assetProfile,topHoldings"
# The module a kind's sectors are in, asked alone when Yahoo refuses the pair.
OWN_MODULE = {"stock": "assetProfile", "etf": "topHoldings", "fund": "topHoldings"}
# Yahoo's sector names (a fund's weighting keys, a share's `sectorKey`, its `sector` in lower
# case with `_` for spaces and hyphens) -> finpanel's.
YAHOO_SECTORS = {
    "basic_materials": "materials",
    "consumer_cyclical": "consumer_discretionary",
    "financial_services": "financials",
    "realestate": "real_estate",
    "real_estate": "real_estate",
    "consumer_defensive": "consumer_staples",
    "healthcare": "health_care",
    "technology": "technology",
    "industrials": "industrials",
    "energy": "energy",
    "utilities": "utilities",
    "communication_services": "communication_services",
}
assert set(YAHOO_SECTORS.values()) <= set(SECTORS)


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


def _sector(name: Any) -> str | None:
    if not isinstance(name, str):
        return None
    return YAHOO_SECTORS.get(re.sub(r"[\s-]+", "_", name.strip().lower()))


def _figure(value: Any) -> Decimal | None:
    """quoteSummary's number: `{"raw": 0.38, "fmt": "38.00%"}`, or a bare one."""
    return decimal(value.get("raw") if isinstance(value, dict) else value)


def _fund_sectors(top: Any) -> Weights | None:
    """A fund's shares part by its sector weights, scaled by `stockPosition`; the rest (bonds,
    cash and anything else) is `bonds_cash`. Shares with no weights are `unknown`. Without a
    `stockPosition`, what the weights leave is the rest. With no weights, a fund holding bonds
    or cash and no shares is all `bonds_cash`. None when it says nothing: no weights, and no
    share, bond or cash position above zero."""
    if not isinstance(top, dict):
        return None
    raw: dict[str, Decimal] = {}
    listed = top.get("sectorWeightings")
    for item in listed if isinstance(listed, list) else []:
        for key, value in item.items() if isinstance(item, dict) else ():
            sector, weight = _sector(key), _figure(value)
            if sector is not None and weight is not None and weight > 0:
                raw[sector] = raw.get(sector, Decimal(0)) + weight
    weighed = sum(raw.values(), Decimal(0))
    stocks = _figure(top.get("stockPosition"))
    if weighed <= 0 and not (stocks or 0) > 0:
        bonds = _figure(top.get("bondPosition")) or Decimal(0)
        cash = _figure(top.get("cashPosition")) or Decimal(0)
        return {"bonds_cash": Decimal(1)} if bonds > 0 or cash > 0 else None
    if stocks is None:
        # The weights are of the whole fund: what they leave is the rest.
        stocks = weighed
    stocks = min(max(stocks, Decimal(0)), Decimal(1))
    out = {k: v / weighed * stocks for k, v in raw.items()} if weighed > 0 else {}
    if weighed <= 0 and stocks > 0:
        out["unknown"] = stocks
    if stocks < 1:
        out["bonds_cash"] = Decimal(1) - stocks
    return exact_weights(out)


def _summary_sectors(payload: Any) -> Weights | None:
    summary = payload.get("quoteSummary") if isinstance(payload, dict) else None
    results = summary.get("result") if isinstance(summary, dict) else None
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        return None
    result = results[0]
    fund = _fund_sectors(result.get("topHoldings"))
    if fund is not None:
        return fund
    profile = result.get("assetProfile")
    if not isinstance(profile, dict):
        return None
    sector = _sector(profile.get("sectorKey")) or _sector(profile.get("sector"))
    return None if sector is None else {sector: Decimal(1)}


class YahooSource:
    name = "yahoo"

    def __init__(
        self,
        *,
        client: httpx.AsyncClient | None = None,
        profile_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S)
        self._gate = asyncio.Semaphore(CONCURRENCY)
        # Sectors' own client, built on first use: it alone holds Yahoo's session cookie.
        self._owns_profiles = profile_client is None
        self._profiles = profile_client
        self._crumb: str | None = None
        self._crumb_lock = asyncio.Lock()
        self._profile_gate = asyncio.Semaphore(CONCURRENCY)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()
        if self._owns_profiles and self._profiles is not None:
            await self._profiles.aclose()

    async def _get(self, path: str, params: dict[str, str | int]) -> Any:
        try:
            async with self._gate:
                response = await get(
                    self._client, BASE + path, params=params, headers=HEADERS, timeout=TIMEOUT_S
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

    # Sectors

    def _profile_client(self) -> httpx.AsyncClient:
        if self._profiles is None:
            self._profiles = httpx.AsyncClient(timeout=TIMEOUT_S)
        return self._profiles

    async def _profile_get(
        self, url: str, params: dict[str, str] | None = None, *, accept: str = "application/json"
    ) -> httpx.Response:
        try:
            return await get(
                self._profile_client(),
                url,
                params=params,
                headers={**HEADERS, "Accept": accept},
                timeout=TIMEOUT_S,
            )
        except httpx.HTTPError:
            raise PriceUnavailable("Yahoo did not answer") from None

    async def _session_crumb(self, refused: str | None) -> str:
        """The crumb, fetched with a fresh cookie when none is kept or Yahoo refused `refused`
        (unless another request already replaced it). One fetch at a time."""
        async with self._crumb_lock:
            if self._crumb is not None and self._crumb != refused:
                return self._crumb
            self._crumb = None
            client = self._profile_client()
            client.cookies.clear()
            # Any answer will do (it is usually a 404): only its cookie is wanted.
            await self._profile_get(f"https://{COOKIE_HOST}", accept="*/*")
            # The crumb is plain text: a request that accepts JSON only gets a 406.
            response = await self._profile_get(f"{SUMMARY_BASE}/v1/test/getcrumb", accept="*/*")
            if response.status_code == 429:
                raise PriceRateLimited(retry_after(response), "Yahoo answered 429")
            crumb = response.text.strip() if response.status_code == 200 else ""
            if not crumb or len(crumb) > 64 or any(c in crumb for c in "<>{} "):
                raise PriceUnavailable(f"Yahoo gave no crumb ({response.status_code})")
            self._crumb = crumb
            return crumb

    async def _summary(self, yahoo_symbol: str, modules: str) -> Any | None:
        """quoteSummary's answer; None when Yahoo has nothing for these modules (404)."""
        url = f"{SUMMARY_BASE}/v10/finance/quoteSummary/{urlquote(yahoo_symbol, safe='')}"
        refused: str | None = None
        for _ in range(2):
            crumb = await self._session_crumb(refused)
            async with self._profile_gate:
                response = await self._profile_get(url, {"modules": modules, "crumb": crumb})
            if response.status_code != 401:
                break
            refused = crumb
        if response.status_code == 404:
            return None
        if response.status_code == 429:
            raise PriceRateLimited(retry_after(response), "Yahoo answered 429")
        if response.status_code != 200:
            raise PriceUnavailable(f"Yahoo answered {response.status_code}")
        try:
            return body(response)
        except ValueError:
            raise PriceUnavailable("Yahoo sent an answer finpanel can't read") from None

    async def sectors(self, listing: Listing) -> Weights | None:
        if not listing.yahoo_symbol:
            raise PriceUnavailable("This listing has no Yahoo symbol")
        payload = await self._summary(listing.yahoo_symbol, BOTH_MODULES)
        if payload is None and listing.kind in OWN_MODULE:
            payload = await self._summary(listing.yahoo_symbol, OWN_MODULE[listing.kind])
        return None if payload is None else _summary_sectors(payload)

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
        at = moment(decimal(meta.get("regularMarketTime")))
        if price is None or not isinstance(currency, str) or not currency or at is None:
            raise PriceUnavailable("Yahoo has no quote for this symbol")
        price, currency = in_main_unit(price, currency)
        return Quote(price, currency, at, self.name)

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
            # The session's day where it trades, not in UTC.
            when = None if at is None else moment(at + offset)
            if when is None or price is None:
                continue
            day = when.date()
            if start <= day <= end:
                value, unit = in_main_unit(price, currency)
                by_day[day] = (day, value, unit)
        return [by_day[day] for day in sorted(by_day)]
