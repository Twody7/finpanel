"""`Pricing`, the facade the investments module prices through, and its Alpha Vantage budget.

Which source prices what:
- crypto: CoinGecko;
- everything else: Alpha Vantage while today's budget lasts and the listing has an Alpha Vantage
  symbol, Yahoo for the rest (and for all of it when no Alpha Vantage key is saved);
- history: Yahoo first, Alpha Vantage when Yahoo fails; CoinGecko for crypto.

A source that fails leaves its listings unpriced: `latest` never raises for one source's sake.
"""

from __future__ import annotations

import asyncio
import dataclasses
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime
from types import TracebackType
from typing import Any, Final

from finpanel.modules.investments.pricing.alphavantage import AlphaVantageSource
from finpanel.modules.investments.pricing.coingecko import CoinGeckoSource
from finpanel.modules.investments.pricing.provider import (
    CoinSource,
    HistoryRow,
    Hit,
    Listing,
    PriceError,
    PriceRateLimited,
    PriceSource,
    PriceUnavailable,
    Quote,
    StockSource,
    Weights,
)
from finpanel.modules.investments.pricing.yahoo import YahooSource
from finpanel.modules.settings.service import SettingsService

GROUP = "pricing"
AV_KEY: Final = "pricing.alpha_vantage.api_key"
CG_KEY: Final = "pricing.coingecko.api_key"
# {"day": "YYYY-MM-DD", "count": n}: Alpha Vantage requests made on that (UTC) day.
USAGE_KEY: Final = "pricing.alpha_vantage.usage"
AV_DAILY_BUDGET = 25
# Search order: what people buy most comes first.
_KIND_ORDER = {"etf": 0, "stock": 0, "fund": 1, "crypto": 2}

log = logging.getLogger("finpanel.investments")


def _utc_today() -> date:
    return datetime.now(UTC).date()


async def _usage(svc: SettingsService, today: date) -> int:
    stored: Any = await svc.get(USAGE_KEY)
    if not isinstance(stored, dict) or stored.get("day") != today.isoformat():
        return 0
    count = stored.get("count")
    return count if isinstance(count, int) and not isinstance(count, bool) else 0


async def budget_reserve(svc: SettingsService, today: date, wanted: int) -> int:
    """Takes up to `wanted` of today's Alpha Vantage requests in one write; how many it got."""
    used = await _usage(svc, today)
    granted = max(0, min(wanted, AV_DAILY_BUDGET - used))
    if granted:
        await svc.set(USAGE_KEY, {"day": today.isoformat(), "count": used + granted}, None)
    return granted


async def budget_take(svc: SettingsService, today: date) -> bool:
    """One Alpha Vantage request from today's budget of 25; False once it is spent."""
    return await budget_reserve(svc, today, 1) == 1


async def budget_spend(svc: SettingsService, today: date) -> None:
    """Alpha Vantage said its limit is reached: ask it nothing more today."""
    if await _usage(svc, today) < AV_DAILY_BUDGET:
        await svc.set(USAGE_KEY, {"day": today.isoformat(), "count": AV_DAILY_BUDGET}, None)


def _failed(source: PriceSource, exc: PriceError) -> None:
    # The type only, as everywhere a source fails: messages carry no URL, but stay out anyway.
    log.warning(
        "price source failed", extra={"provider": source.name, "error_type": type(exc).__name__}
    )


class Pricing:
    def __init__(
        self,
        *,
        yahoo: StockSource,
        coingecko: CoinSource,
        alpha_vantage: PriceSource | None,
        settings: SettingsService,
        today: Callable[[], date] = _utc_today,
    ) -> None:
        self.yahoo = yahoo
        self.coingecko = coingecko
        self.alpha_vantage = alpha_vantage
        self._settings = settings
        self._today = today
        # Called after each write to the Alpha Vantage budget. A caller that makes many requests
        # builds the facade on a settings session of its own and passes that session's `commit`,
        # so the budget row's lock is released before any request is made.
        self.after_budget_write: Callable[[], Awaitable[None]] | None = None

    async def __aenter__(self) -> Pricing:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        sources = [self.yahoo, self.coingecko]
        if self.alpha_vantage is not None:
            sources.append(self.alpha_vantage)
        await asyncio.gather(*(source.aclose() for source in sources))

    # Search

    async def search(
        self, query: str, *, crypto_currency: str | None = None, coins: bool = True
    ) -> list[Listing]:
        """Yahoo's listings and CoinGecko's coins, ETFs and stocks first, each (kind, symbol,
        exchange) once (coins also by CoinGecko id). Coins are listed in `crypto_currency` when
        given. Without `coins`, Yahoo alone is asked (a broker's line: Ruling 92). Raises only
        when every source asked fails."""
        sources: tuple[PriceSource, ...] = (self.yahoo, self.coingecko) if coins else (self.yahoo,)
        outcomes = await asyncio.gather(
            *(source.search(query) for source in sources), return_exceptions=True
        )
        found: list[Listing] = []
        errors: list[PriceError] = []
        for source, outcome in zip(sources, outcomes, strict=True):
            if isinstance(outcome, PriceError):
                _failed(source, outcome)
                errors.append(outcome)
            elif isinstance(outcome, BaseException):
                raise outcome
            else:
                found.extend(outcome)
        if len(errors) == len(outcomes):
            raise next((e for e in errors if isinstance(e, PriceRateLimited)), errors[0])
        unique: dict[tuple[str, str, str, str], Listing] = {}
        for listing in found:
            if listing.kind == "crypto" and crypto_currency:
                listing = dataclasses.replace(listing, currency=crypto_currency.upper())
            # Two coins can share a ticker; CoinGecko's id tells them apart.
            coin_id = (listing.coingecko_id or "") if listing.kind == "crypto" else ""
            key = (listing.kind, listing.symbol, listing.exchange, coin_id)
            unique.setdefault(key, listing)
        return sorted(unique.values(), key=lambda listing: _KIND_ORDER.get(listing.kind, 3))

    async def find_listings(self, query: str) -> list[Hit]:
        """Yahoo's exchange listings only, never CoinGecko's coins: what a broker's statement
        line can be (Ruling 70), so its ISIN or name is sent to one source, not two. One
        request; their currencies are read one at a time (`complete_listing`), only for the
        results the caller wants. Raises the source's error when it fails."""
        try:
            return await self.yahoo.find(query)
        except PriceError as exc:
            _failed(self.yahoo, exc)
            raise

    async def find_coin(self, symbol: str, *, currency: str) -> Listing | None:
        """The coin CoinGecko lists under this ticker with the highest market cap, priced in
        `currency`; None when none has the ticker. Only CoinGecko is asked, with the ticker
        alone: an exchange's asset (Kraken's). Raises the source's error when it fails."""
        wanted = symbol.strip().upper()
        try:
            found = await self.coingecko.find_coins(wanted)
        except PriceError as exc:
            _failed(self.coingecko, exc)
            raise
        for listing in found:
            if listing.kind == "crypto" and listing.coingecko_id and listing.symbol == wanted:
                return dataclasses.replace(listing, currency=currency.upper())
        return None

    async def complete_listing(self, hit: Hit) -> Listing | None:
        """A result as a listing, reading its currency when the search didn't give it; None
        when the source can't say or it isn't one finpanel can keep."""
        try:
            return await self.yahoo.complete(hit)
        except PriceError as exc:
            _failed(self.yahoo, exc)
            return None

    async def sectors(self, listing: Listing) -> Weights | None:
        """How the listing spreads across the sectors, from Yahoo alone (never Alpha Vantage,
        whose daily budget is the prices'; a coin is never asked). None when Yahoo has nothing
        on it. Raises the source's error when it didn't answer."""
        try:
            return await self.yahoo.sectors(listing)
        except PriceError as exc:
            _failed(self.yahoo, exc)
            raise

    # Quotes

    async def _ask(self, source: PriceSource, listings: list[Listing]) -> dict[Listing, Quote]:
        try:
            return await source.latest(listings)
        except PriceError as exc:
            _failed(source, exc)
            return {}

    async def latest(self, listings: list[Listing]) -> dict[Listing, Quote]:
        quotes: dict[Listing, Quote] = {}
        coins = [item for item in listings if item.kind == "crypto" and item.coingecko_id]
        if coins:
            quotes.update(await self._ask(self.coingecko, coins))
        others = [item for item in listings if item.kind != "crypto"]
        if self.alpha_vantage is not None:
            quotes.update(await self._latest_from_alpha_vantage(self.alpha_vantage, others))
        rest = [item for item in others if item not in quotes and item.yahoo_symbol]
        if rest:
            quotes.update(await self._ask(self.yahoo, rest))
        return quotes

    async def _latest_from_alpha_vantage(
        self, source: PriceSource, listings: list[Listing]
    ) -> dict[Listing, Quote]:
        wanted = [item for item in listings if item.av_symbol]
        if not wanted:
            return {}
        today = self._today()
        granted = await budget_reserve(self._settings, today, len(wanted))
        await self._budget_written()
        quotes: dict[Listing, Quote] = {}
        # One listing per call, so a limit hit midway keeps what was priced before it.
        for item in wanted[:granted]:
            try:
                quotes.update(await source.latest([item]))
            except PriceRateLimited as exc:
                _failed(source, exc)
                await budget_spend(self._settings, today)
                await self._budget_written()
                break
            except PriceUnavailable:
                continue
        return quotes

    async def _take_budget(self) -> bool:
        taken = await budget_take(self._settings, self._today())
        await self._budget_written()
        return taken

    async def _budget_written(self) -> None:
        if self.after_budget_write is not None:
            await self.after_budget_write()

    # History

    async def history(self, listing: Listing, start: date, end: date) -> list[HistoryRow]:
        """Daily closes, oldest first. Raises the last source's error when none could answer;
        an empty list means a source answered with no session in the range."""
        if listing.kind == "crypto":
            if not listing.coingecko_id:
                raise PriceUnavailable("This listing has no CoinGecko id")
            return await self.coingecko.history(listing, start, end)
        error: PriceError = PriceUnavailable("No source can price this listing's history")
        if listing.yahoo_symbol:
            try:
                return await self.yahoo.history(listing, start, end)
            except PriceError as exc:
                _failed(self.yahoo, exc)
                error = exc
        if self.alpha_vantage is not None and listing.av_symbol and await self._take_budget():
            try:
                return await self.alpha_vantage.history(listing, start, end)
            except PriceError as exc:
                _failed(self.alpha_vantage, exc)
                error = exc
        raise error


def _key(value: Any) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


async def build_pricing(settings: SettingsService) -> Pricing:
    av_key = _key(await settings.get(AV_KEY))
    cg_key = _key(await settings.get(CG_KEY))
    return Pricing(
        yahoo=YahooSource(),
        coingecko=CoinGeckoSource(cg_key),
        alpha_vantage=AlphaVantageSource(av_key) if av_key else None,
        settings=settings,
    )


# How every caller builds its prices: refresh jobs, search, backfill. The test suite swaps in a
# facade over fakes here (tests/modules/investments/conftest.py `fake_pricing`).
FACTORY: Callable[[SettingsService], Awaitable[Pricing]] = build_pricing
