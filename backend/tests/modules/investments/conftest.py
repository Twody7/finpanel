from __future__ import annotations

import asyncio
import re
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.modules.banking.models import Account
from finpanel.modules.household.models import Household
from finpanel.modules.investments.models import Holding, Instrument
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.investments.pricing.provider import Hit, Listing, PriceUnavailable, Quote
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.settings.service import SettingsService


@pytest.fixture
async def account(household: Household, db: AsyncSession) -> Account:
    a = Account(
        household_id=household.id,
        kind="manual",
        manual_kind="broker_cash",
        display_name="Test broker",
        currency="EUR",
    )
    db.add(a)
    await db.flush()
    return a


@pytest.fixture
async def instrument(household: Household, db: AsyncSession) -> Instrument:
    i = Instrument(
        household_id=household.id,
        kind="etf",
        name="Example World ETF",
        symbol="EXW",
        exchange="AMS",
        currency="EUR",
    )
    db.add(i)
    await db.flush()
    return i


@pytest.fixture
async def holding(account: Account, instrument: Instrument, db: AsyncSession) -> Holding:
    h = Holding(account_id=account.id, instrument_id=instrument.id, source="manual")
    db.add(h)
    await db.flush()
    return h


class FakePriceSource:
    """An in-memory `PriceSource`. `quotes` and `histories` hold what it knows; with
    `default_price` set it prices any listing it is asked about. `asked` records every listing
    `latest` was asked for, `calls` every call. `raise_on["latest"] = [None, PriceRateLimited(1)]`
    lets the next call through and makes the one after raise; the list empties as it is used."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.quotes: dict[Listing, Quote] = {}
        self.histories: dict[Listing, list[tuple[date, Decimal, str]]] = {}
        self.results: list[Listing] = []
        self.default_price: Decimal | None = None
        self.as_of = datetime(2026, 10, 23, 15, 30, tzinfo=UTC)
        self.raise_on: dict[str, list[Exception | None]] = {}
        self.asked: list[Listing] = []
        # Results' currencies read (`complete`), by Yahoo symbol, in order.
        self.completed: list[str] = []
        self._found: dict[str, Listing] = {}
        self.calls: list[str] = []
        self.closed = False
        # Sectors by Yahoo symbol: weights, None (nothing on it) or an exception to raise.
        # Anything not here has nothing on it. `profiled` records every symbol asked.
        self.profiles: dict[str, Any] = {}
        self.profiled: list[str] = []
        # Seconds each sectors call takes (or, by symbol, `profile_delays`), so a test can see
        # how many run at once.
        self.profile_delay = 0.0
        self.profile_delays: dict[str, float] = {}
        self.in_flight = 0
        self.most_in_flight = 0

    def _check(self, name: str) -> None:
        self.calls.append(name)
        queue = self.raise_on.get(name)
        if queue:
            exc = queue.pop(0)
            if exc is not None:
                raise exc

    def price(self, listing: Listing, price: str, currency: str | None = None) -> Quote:
        quote = Quote(Decimal(price), currency or listing.currency, self.as_of, self.name)
        self.quotes[listing] = quote
        return quote

    async def search(self, query: str) -> list[Listing]:
        self._check("search")
        return list(self.results)

    async def find(self, query: str) -> list[Hit]:
        """`search`'s listings as results without a currency (Yahoo's search gives none), so
        each one `complete` makes a listing counts as a read (`completed`). A test that
        replaces `search` replaces what this finds."""
        # As Yahoo: a result carries the ISIN only when the query was one.
        isin = query if re.fullmatch(r"[A-Z]{2}[A-Z0-9]{9}[0-9]", query) else None
        hits = []
        for found in await self.search(query):
            symbol = found.yahoo_symbol or found.symbol
            self._found[symbol] = found
            hits.append(Hit(symbol, found.kind, found.name, found.exchange, isin, None))
        return hits

    async def find_coins(self, symbol: str) -> list[Listing]:
        """`search`'s coins with exactly this ticker, in its order (the fake's market caps): a
        test that replaces `search` replaces what this finds."""
        wanted = symbol.strip().upper()
        return [x for x in await self.search(wanted) if x.symbol == wanted]

    async def complete(self, hit: Hit) -> Listing | None:
        self._check("complete")
        self.completed.append(hit.yahoo_symbol)
        return self._found.get(hit.yahoo_symbol)

    async def latest(self, listings: list[Listing]) -> dict[Listing, Quote]:
        self._check("latest")
        if not listings:
            raise PriceUnavailable(f"{self.name}: nothing to ask")
        self.asked.extend(listings)
        out: dict[Listing, Quote] = {}
        for listing in listings:
            quote = self.quotes.get(listing)
            if quote is None and self.default_price is not None:
                quote = Quote(self.default_price, listing.currency, self.as_of, self.name)
            if quote is not None:
                out[listing] = quote
        return out

    async def history(
        self, listing: Listing, start: date, end: date
    ) -> list[tuple[date, Decimal, str]]:
        self._check("history")
        rows = self.histories.get(listing)
        if rows is None:
            raise PriceUnavailable(f"{self.name}: no history")
        return [row for row in rows if start <= row[0] <= end]

    async def sectors(self, listing: Listing) -> dict[str, Decimal] | None:
        symbol = listing.yahoo_symbol or ""
        self.profiled.append(symbol)
        self.in_flight += 1
        self.most_in_flight = max(self.most_in_flight, self.in_flight)
        try:
            await asyncio.sleep(self.profile_delays.get(symbol, self.profile_delay))
        finally:
            self.in_flight -= 1
        answer = self.profiles.get(symbol)
        if isinstance(answer, BaseException):
            raise answer
        return None if answer is None else {k: Decimal(str(v)) for k, v in answer.items()}

    async def aclose(self) -> None:
        self.closed = True


class FakePricing:
    """Three fake sources behind a real `Pricing`, so the facade's routing and the Alpha Vantage
    budget run as they do in production while nothing reaches the network."""

    def __init__(self) -> None:
        self.yahoo = FakePriceSource("yahoo")
        self.alpha_vantage = FakePriceSource("alpha_vantage")
        self.coingecko = FakePriceSource("coingecko")
        # False builds the facade as FACTORY does when no Alpha Vantage key is saved.
        self.alpha_vantage_key = True
        self.today = date(2026, 10, 23)

    def build(self, settings: SettingsService) -> Pricing:
        return Pricing(
            yahoo=self.yahoo,
            coingecko=self.coingecko,
            alpha_vantage=self.alpha_vantage if self.alpha_vantage_key else None,
            settings=settings,
            today=lambda: self.today,
        )


@pytest.fixture
def fake_pricing(monkeypatch: pytest.MonkeyPatch) -> FakePricing:
    """Everything that prices goes through `pricing.service.FACTORY`: one patch reaches all of
    it, and nothing reaches Yahoo, Alpha Vantage or CoinGecko."""
    fake = FakePricing()

    async def factory(settings: SettingsService) -> Pricing:
        return fake.build(settings)

    monkeypatch.setattr(pricing_service, "FACTORY", factory)
    return fake


def listing(**overrides: Any) -> Listing:
    """An invented Xetra ETF listing; any field can be overridden."""
    values: dict[str, Any] = {
        "kind": "etf",
        "name": "Example ETF",
        "symbol": "ABC",
        "exchange": "GER",
        "currency": "EUR",
        "isin": None,
        "yahoo_symbol": "ABC.DE",
        "av_symbol": "ABC.DEX",
        "coingecko_id": None,
    }
    values.update(overrides)
    return Listing(**values)


class FakeEcb:
    """An in-memory `EcbSource`: `today` answers `daily`, `days` answers `history` and, the
    last 90 of them before `today_on`, `recent`."""

    def __init__(self) -> None:
        self.today: dict[str, Decimal] = {}
        self.today_on = date(2026, 10, 23)
        self.days: dict[date, dict[str, Decimal]] = {}
        self.calls: list[str] = []

    async def daily(self) -> tuple[date, dict[str, Decimal]]:
        self.calls.append("daily")
        return self.today_on, dict(self.today)

    async def history(self) -> dict[date, dict[str, Decimal]]:
        self.calls.append("history")
        return {day: dict(rates) for day, rates in self.days.items()}

    async def recent(self) -> dict[date, dict[str, Decimal]]:
        self.calls.append("recent")
        since = self.today_on - timedelta(days=90)
        return {day: dict(rates) for day, rates in self.days.items() if day > since}


@pytest.fixture(autouse=True)
def _no_ecb(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Nothing in these tests reaches the ECB, even a buy that asks for rates on demand: a
    test that looks at what was asked uses `fake_ecb`."""
    from finpanel.modules.investments import fx

    monkeypatch.setattr(fx, "FACTORY", FakeEcb)
    # Each test starts with no on-demand download behind it.
    fx.reset_on_demand()
    yield
    fx.reset_on_demand()


@pytest.fixture
def fake_ecb(monkeypatch: pytest.MonkeyPatch) -> FakeEcb:
    """`fx.FACTORY` builds this instead of the real source: nothing reaches the ECB."""
    from finpanel.modules.investments import fx

    fake = FakeEcb()
    monkeypatch.setattr(fx, "FACTORY", lambda: fake)
    return fake


# Logos


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 24


class FakeLogoSource:
    """An in-memory `LogoSource`: `images` answers by symbol (or CoinGecko id) with an image,
    None (no logo) or an exception to raise; anything it isn't told about has no logo.
    `asked` records every target."""

    def __init__(self, name: str) -> None:
        self.name = name
        self.images: dict[str, Any] = {}
        self.asked: list[Any] = []
        self.closed = False

    async def logo(self, target: Any) -> Any:
        self.asked.append(target)
        key = target.coingecko_id if target.kind == "crypto" else target.symbol
        answer = self.images.get(key)
        if isinstance(answer, BaseException):
            raise answer
        return answer

    async def aclose(self) -> None:
        self.closed = True


class FakeLogos:
    def __init__(self) -> None:
        self.coins = FakeLogoSource("coingecko")
        self.stocks = FakeLogoSource("fmp")

    def build(self) -> Any:
        from finpanel.modules.investments.logos.service import Logos

        return Logos(coins=self.coins, stocks=self.stocks)

    @property
    def asked(self) -> list[Any]:
        return [*self.coins.asked, *self.stocks.asked]


@pytest.fixture(autouse=True)
def fake_logos(monkeypatch: pytest.MonkeyPatch) -> FakeLogos:
    """Nothing in these tests reaches CoinGecko's or FMP's logos: `logos.service.FACTORY`
    builds fakes, which have no logo unless a test gives them one."""
    from finpanel.modules.investments.logos import service as logos_service

    fake = FakeLogos()

    async def factory(settings: SettingsService) -> Any:
        return fake.build()

    monkeypatch.setattr(logos_service, "FACTORY", factory)
    return fake
