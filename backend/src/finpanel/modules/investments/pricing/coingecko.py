"""CoinGecko: the only module that knows its URLs and fields.

The household's demo key, when saved, goes in the `x-cg-demo-api-key` header (never in the
URL); without one the keyless public API is used, with lower limits. Both serve at most 365
days of history. Prices are read as exact decimals: a coin worth 0.0000042 keeps each digit.

History: CoinGecko's daily points sit at 00:00 UTC, and the one stamped D is the price as D
began, i.e. the close of D - 1. It is returned under D - 1, so a month's last day is valued at
that day's close. The one point that isn't at midnight is the price now, no close: it is left
out (today's price is the refresh's).
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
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
    HistoryRow,
    Listing,
    PriceRateLimited,
    PriceUnavailable,
    Quote,
    storable,
)
from finpanel.modules.investments.quiet import quiet

HOST = "api.coingecko.com"
BASE = f"https://{HOST}/api/v3"
# Its calls carry a coin's id or what was searched: never logged.
quiet(HOST)
KEY_HEADER = "x-cg-demo-api-key"
EXCHANGE = "CoinGecko"
# Search results are listed in this currency; `Pricing.search` can ask for another.
SEARCH_CURRENCY = "USD"
SEARCH_RESULTS = 10
# Ids per /simple/price request, to keep the URL short.
IDS_PER_REQUEST = 50
MAX_HISTORY_DAYS = 365


def _now() -> datetime:
    return datetime.now(UTC)


def _close_day(at: datetime) -> date | None:
    """The day a point closes: the day before, for a point at 00:00 UTC; None for any other
    point, which is a price during its day."""
    if at.time() != time(0):
        return None
    return at.date() - timedelta(days=1)


def _by_market_cap(coin: Any) -> int:
    """The highest market cap first (rank 1); a coin without a rank last. Stable: CoinGecko's
    own order otherwise."""
    rank = coin.get("market_cap_rank") if isinstance(coin, dict) else None
    return rank if isinstance(rank, int) and not isinstance(rank, bool) and rank > 0 else 1 << 62


class CoinGeckoSource:
    name = "coingecko"

    def __init__(
        self,
        api_key: str | None,
        *,
        client: httpx.AsyncClient | None = None,
        now: Callable[[], datetime] = _now,
        today: Callable[[], date] | None = None,
    ) -> None:
        self.api_key = api_key or None
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S)
        self._now = now
        self._today = today or (lambda: self._now().date())

    def __repr__(self) -> str:
        return f"CoinGeckoSource(keyed={self.api_key is not None})"

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _get(self, path: str, params: dict[str, str]) -> Any:
        headers = {"Accept": "application/json"}
        if self.api_key:
            headers[KEY_HEADER] = self.api_key
        try:
            response = await get(
                self._client, BASE + path, params=params, headers=headers, timeout=TIMEOUT_S
            )
        except httpx.HTTPError:
            raise PriceUnavailable("CoinGecko did not answer") from None
        if response.status_code == 429:
            raise PriceRateLimited(retry_after(response), "CoinGecko answered 429")
        if response.status_code != 200:
            raise PriceUnavailable(f"CoinGecko answered {response.status_code}")
        try:
            return body(response)
        except ValueError:
            raise PriceUnavailable("CoinGecko sent an answer finpanel can't read") from None

    async def search(self, query: str) -> list[Listing]:
        return self._listings(await self._coins(query), limit=SEARCH_RESULTS)

    async def find_coins(self, symbol: str) -> list[Listing]:
        """The coins listed under exactly this ticker, the highest market cap first (rank 1;
        a coin without a rank last). Only an exchange's asset is resolved this way: the
        search's own order is CoinGecko's."""
        wanted = symbol.strip().upper()
        coins = [
            c
            for c in await self._coins(wanted)
            if isinstance(c, dict) and str(c.get("symbol") or "").strip().upper() == wanted
        ]
        return self._listings(sorted(coins, key=_by_market_cap), limit=SEARCH_RESULTS)

    async def _coins(self, query: str) -> list[Any]:
        payload = await self._get("/search", {"query": query})
        coins = payload.get("coins") if isinstance(payload, dict) else None
        return coins if isinstance(coins, list) else []

    def _listings(self, coins: list[Any], *, limit: int) -> list[Listing]:
        listings: list[Listing] = []
        for coin in coins:
            if not isinstance(coin, dict):
                continue
            cid, name, symbol = coin.get("id"), coin.get("name"), coin.get("symbol")
            if not (isinstance(cid, str) and isinstance(name, str) and isinstance(symbol, str)):
                continue
            # One that couldn't be added (`ListingIn`) is left out of the results.
            listing = storable(
                Listing(
                    kind="crypto",
                    name=name.strip(),
                    symbol=symbol.strip().upper(),
                    exchange=EXCHANGE,
                    currency=SEARCH_CURRENCY,
                    coingecko_id=cid,
                )
            )
            if listing is None:
                continue
            listings.append(listing)
            if len(listings) == limit:
                break
        return listings

    async def latest(self, listings: list[Listing]) -> dict[Listing, Quote]:
        askable = [listing for listing in listings if listing.coingecko_id]
        if not askable:
            raise PriceUnavailable("No listing has a CoinGecko id")
        by_currency: dict[str, list[Listing]] = {}
        for listing in askable:
            by_currency.setdefault(listing.currency.lower(), []).append(listing)
        quotes: dict[Listing, Quote] = {}
        for currency, group in by_currency.items():
            ids = list(dict.fromkeys(listing.coingecko_id or "" for listing in group))
            prices: dict[str, Any] = {}
            for i in range(0, len(ids), IDS_PER_REQUEST):
                try:
                    payload = await self._get(
                        "/simple/price",
                        {
                            "ids": ",".join(ids[i : i + IDS_PER_REQUEST]),
                            "vs_currencies": currency,
                            "include_last_updated_at": "true",
                            "precision": "full",
                        },
                    )
                except PriceRateLimited:
                    if not quotes and not prices:
                        raise
                    break
                except PriceUnavailable:
                    continue
                if isinstance(payload, dict):
                    prices.update(payload)
            for listing in group:
                entry = prices.get(listing.coingecko_id or "")
                quote = self._quote(entry, currency) if isinstance(entry, dict) else None
                if quote is not None:
                    quotes[listing] = quote
        return quotes

    def _quote(self, entry: dict[str, Any], currency: str) -> Quote | None:
        price = decimal(entry.get(currency))
        if price is None:
            return None
        # No time sent is now; one sent that is no time leaves the price out.
        updated = entry.get("last_updated_at")
        as_of = self._now() if updated is None else moment(decimal(updated))
        if as_of is None:
            return None
        try:
            return Quote(price, currency.upper(), as_of, self.name)
        except PriceUnavailable:
            return None

    async def history(self, listing: Listing, start: date, end: date) -> list[HistoryRow]:
        if not listing.coingecko_id:
            raise PriceUnavailable("This listing has no CoinGecko id")
        days = min(max((self._today() - start).days + 1, 1), MAX_HISTORY_DAYS)
        payload = await self._get(
            f"/coins/{urlquote(listing.coingecko_id, safe='')}/market_chart",
            {"vs_currency": listing.currency.lower(), "days": str(days), "interval": "daily"},
        )
        points = payload.get("prices") if isinstance(payload, dict) else None
        if not isinstance(points, list):
            raise PriceUnavailable("CoinGecko has no price history for this coin")
        by_day: dict[date, HistoryRow] = {}
        for point in points:
            if not isinstance(point, list) or len(point) != 2:
                continue
            at, price = moment(decimal(point[0]), per_second=1000), decimal(point[1])
            if at is None or price is None:
                continue
            day = _close_day(at)
            if day is not None and start <= day <= end:
                # One close a day: a repeated stamp replaces it.
                by_day[day] = (day, price, listing.currency.upper())
        return [by_day[day] for day in sorted(by_day)]
