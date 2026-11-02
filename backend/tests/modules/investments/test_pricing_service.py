"""The `Pricing` facade: which source prices what, the Alpha Vantage daily budget, the merged
search, and FACTORY. The sources are fakes (conftest.py); the budget lives in a real setting."""

from __future__ import annotations

import base64
from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import settings_registry
from finpanel.modules.investments.pricing import service
from finpanel.modules.investments.pricing.alphavantage import AlphaVantageSource
from finpanel.modules.investments.pricing.coingecko import CoinGeckoSource
from finpanel.modules.investments.pricing.provider import (
    PriceRateLimited,
    PriceUnavailable,
)
from finpanel.modules.investments.pricing.service import (
    AV_DAILY_BUDGET,
    USAGE_KEY,
    budget_take,
)
from finpanel.modules.investments.pricing.yahoo import YahooSource
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from tests.conftest import MASTER_KEY
from tests.modules.investments.conftest import FakePricing, listing

TODAY = date(2026, 10, 23)


@pytest.fixture
def svc(db: AsyncSession) -> SettingsService:
    # The suite's master key: a data key the app wrapped earlier in the run must unwrap.
    return SettingsService(db, DataKeyProvider(base64.b64decode(MASTER_KEY)))


def test_the_usage_setting_is_internal_json_in_the_pricing_group() -> None:
    desc = settings_registry.get(USAGE_KEY)
    assert (USAGE_KEY, desc.type, desc.internal, desc.group, desc.is_secret) == (
        "pricing.alpha_vantage.usage",
        "json",
        True,
        "pricing",
        False,
    )


async def test_budget_take_allows_25_a_day_and_starts_again_the_next(
    svc: SettingsService,
) -> None:
    assert AV_DAILY_BUDGET == 25
    taken = [await budget_take(svc, TODAY) for _ in range(26)]
    assert taken == [True] * 25 + [False]
    assert await svc.get(USAGE_KEY) == {"day": "2026-10-23", "count": 25}

    assert await budget_take(svc, TODAY + timedelta(days=1)) is True
    assert await svc.get(USAGE_KEY) == {"day": "2026-10-24", "count": 1}


async def test_latest_uses_alpha_vantage_until_the_daily_budget_is_spent_then_yahoo(
    svc: SettingsService,
) -> None:
    fake = FakePricing()
    fake.alpha_vantage.default_price = Decimal("10")
    fake.yahoo.default_price = Decimal("11")
    listings = [
        listing(symbol=f"S{n}", yahoo_symbol=f"S{n}.DE", av_symbol=f"S{n}.DEX") for n in range(26)
    ]

    quotes = await fake.build(svc).latest(listings)

    assert fake.alpha_vantage.asked == listings[:25]
    assert fake.yahoo.asked == listings[25:]
    assert {q.provider for item, q in quotes.items() if item in listings[:25]} == {"alpha_vantage"}
    assert quotes[listings[25]].provider == "yahoo"
    assert len(quotes) == 26
    assert await svc.get(USAGE_KEY) == {"day": "2026-10-23", "count": 25}

    # The budget is spent: a second refresh the same day goes to Yahoo alone.
    await fake.build(svc).latest(listings[:2])
    assert len(fake.alpha_vantage.asked) == 25
    assert fake.yahoo.asked[-2:] == listings[:2]


async def test_listings_alpha_vantage_cannot_price_go_to_yahoo(svc: SettingsService) -> None:
    fake = FakePricing()
    priced = listing(symbol="AAA", yahoo_symbol="AAA.DE", av_symbol="AAA.DEX")
    unknown = listing(symbol="BBB", yahoo_symbol="BBB.DE", av_symbol="BBB.DEX")
    no_av = listing(symbol="CCC", exchange="AMS", yahoo_symbol="CCC.AS", av_symbol=None)
    fake.alpha_vantage.price(priced, "10")
    fake.yahoo.default_price = Decimal("20")

    quotes = await fake.build(svc).latest([priced, unknown, no_av])

    assert fake.alpha_vantage.asked == [priced, unknown]
    assert fake.yahoo.asked == [unknown, no_av]
    assert {item.symbol: q.provider for item, q in quotes.items()} == {
        "AAA": "alpha_vantage",
        "BBB": "yahoo",
        "CCC": "yahoo",
    }


async def test_an_alpha_vantage_rate_limit_spends_the_day_and_sends_the_rest_to_yahoo(
    svc: SettingsService,
) -> None:
    fake = FakePricing()
    first, second, third = (
        listing(symbol=s, yahoo_symbol=f"{s}.DE", av_symbol=f"{s}.DEX") for s in ("A", "B", "C")
    )
    fake.alpha_vantage.default_price = Decimal("1")
    fake.alpha_vantage.raise_on["latest"] = [None, PriceRateLimited(None)]
    fake.yahoo.default_price = Decimal("2")

    quotes = await fake.build(svc).latest([first, second, third])

    assert quotes[first].provider == "alpha_vantage"
    assert (quotes[second].provider, quotes[third].provider) == ("yahoo", "yahoo")
    assert fake.alpha_vantage.calls == ["latest", "latest"]
    usage = await svc.get(USAGE_KEY)
    assert usage == {"day": "2026-10-23", "count": AV_DAILY_BUDGET}


async def test_without_an_alpha_vantage_key_everything_goes_to_yahoo(
    svc: SettingsService,
) -> None:
    fake = FakePricing()
    fake.alpha_vantage_key = False
    fake.yahoo.default_price = Decimal("3")
    one = listing()

    quotes = await fake.build(svc).latest([one])

    assert quotes[one].provider == "yahoo"
    assert fake.alpha_vantage.calls == []
    assert await svc.get(USAGE_KEY) is None


async def test_crypto_is_priced_by_coingecko_only(svc: SettingsService) -> None:
    fake = FakePricing()
    coin = listing(
        kind="crypto",
        name="Examplecoin",
        symbol="EXC",
        exchange="CoinGecko",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="examplecoin",
    )
    fake.coingecko.price(coin, "0.0000042")
    fake.yahoo.default_price = Decimal("1")
    fake.alpha_vantage.default_price = Decimal("1")

    quotes = await fake.build(svc).latest([coin])

    assert quotes[coin].price == Decimal("0.0000042")
    assert fake.coingecko.asked == [coin]
    assert fake.yahoo.asked == fake.alpha_vantage.asked == []


async def test_a_failing_source_leaves_the_others_priced(svc: SettingsService) -> None:
    fake = FakePricing()
    fake.alpha_vantage_key = False
    stock = listing(kind="stock", symbol="XYZ", exchange="NMS", currency="USD", yahoo_symbol="XYZ")
    coin = listing(kind="crypto", symbol="EXC", yahoo_symbol=None, coingecko_id="examplecoin")
    fake.yahoo.raise_on["latest"] = [PriceRateLimited(60)]
    fake.coingecko.price(coin, "5")

    quotes = await fake.build(svc).latest([stock, coin])

    assert list(quotes) == [coin]


async def test_search_merges_and_deduplicates(svc: SettingsService) -> None:
    fake = FakePricing()
    index = listing(
        kind="other", name="Example Index", symbol="IDX", yahoo_symbol="^IDX", av_symbol=None
    )
    stock = listing(kind="stock", name="Example Corp", symbol="XYZ", exchange="NMS", currency="USD")
    etf = listing()
    fund = listing(kind="fund", name="Example Fund", symbol="FND", exchange="FRA")
    etf_again = listing(name="Example ETF Acc", yahoo_symbol="ABC.DE")
    etf_elsewhere = listing(
        exchange="LSE", currency="GBP", yahoo_symbol="ABC.L", av_symbol="ABC.LON"
    )
    coin = listing(
        kind="crypto",
        name="Examplecoin",
        symbol="EXC",
        exchange="CoinGecko",
        currency="USD",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="examplecoin",
    )
    coin_again = listing(
        kind="crypto",
        name="Examplecoin Bridged",
        symbol="EXC",
        exchange="CoinGecko",
        currency="USD",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="examplecoin-bridged",
    )
    fake.yahoo.results = [index, stock, fund, etf, etf_again, etf_elsewhere]
    fake.coingecko.results = [coin, coin_again]

    results = await fake.build(svc).search("example")

    assert [(r.kind, r.symbol, r.exchange) for r in results] == [
        ("stock", "XYZ", "NMS"),
        ("etf", "ABC", "GER"),
        ("etf", "ABC", "LSE"),
        ("fund", "FND", "FRA"),
        ("crypto", "EXC", "CoinGecko"),
        ("crypto", "EXC", "CoinGecko"),
        ("other", "IDX", "GER"),
    ]
    assert results[1] is etf
    # Two coins sharing a ticker stay apart; CoinGecko's id is what differs.
    assert [r.coingecko_id for r in results if r.kind == "crypto"] == [
        "examplecoin",
        "examplecoin-bridged",
    ]


async def test_search_prices_crypto_in_the_currency_asked_for(svc: SettingsService) -> None:
    fake = FakePricing()
    fake.coingecko.results = [
        listing(kind="crypto", symbol="EXC", exchange="CoinGecko", currency="USD", coingecko_id="x")
    ]
    fake.yahoo.results = [listing(currency="USD")]

    results = await fake.build(svc).search("example", crypto_currency="EUR")

    assert [(r.kind, r.currency) for r in results] == [("etf", "USD"), ("crypto", "EUR")]


async def test_search_survives_one_source_failing_but_not_both(svc: SettingsService) -> None:
    fake = FakePricing()
    fake.yahoo.results = [listing()]
    fake.coingecko.raise_on["search"] = [PriceRateLimited(30), PriceRateLimited(30)]

    assert len(await fake.build(svc).search("example")) == 1

    fake.yahoo.raise_on["search"] = [PriceUnavailable("Yahoo answered 503")]
    with pytest.raises(PriceRateLimited):
        await fake.build(svc).search("example")


async def test_history_tries_yahoo_then_alpha_vantage(svc: SettingsService) -> None:
    fake = FakePricing()
    etf = listing()
    rows = [(date(2026, 10, 1), Decimal("100"), "EUR"), (date(2026, 10, 2), Decimal("101"), "EUR")]
    fake.alpha_vantage.histories[etf] = rows
    fake.yahoo.raise_on["history"] = [PriceUnavailable("Yahoo answered 404")]

    got = await fake.build(svc).history(etf, date(2026, 10, 1), date(2026, 10, 2))

    assert got == rows
    assert fake.yahoo.calls == ["history"]
    assert (await svc.get(USAGE_KEY))["count"] == 1

    fake.yahoo.histories[etf] = rows[:1]
    got = await fake.build(svc).history(etf, date(2026, 10, 1), date(2026, 10, 2))
    assert got == rows[:1]
    assert fake.alpha_vantage.calls == ["history"]


async def test_history_of_crypto_comes_from_coingecko_and_failures_raise(
    svc: SettingsService,
) -> None:
    fake = FakePricing()
    coin = listing(kind="crypto", symbol="EXC", yahoo_symbol=None, av_symbol=None, coingecko_id="x")
    fake.coingecko.histories[coin] = [(date(2026, 10, 1), Decimal("2"), "EUR")]

    assert await fake.build(svc).history(coin, date(2026, 10, 1), date(2026, 10, 1)) == [
        (date(2026, 10, 1), Decimal("2"), "EUR")
    ]

    with pytest.raises(PriceUnavailable):
        await fake.build(svc).history(listing(), date(2026, 10, 1), date(2026, 10, 1))


async def test_factory_reads_the_keys(svc: SettingsService) -> None:
    keyless = await service.FACTORY(svc)
    try:
        assert keyless.alpha_vantage is None
        assert isinstance(keyless.yahoo, YahooSource)
        assert isinstance(keyless.coingecko, CoinGeckoSource)
        assert keyless.coingecko.api_key is None
    finally:
        await keyless.aclose()

    await svc.set("pricing.alpha_vantage.api_key", "av-invented", None)
    await svc.set("pricing.coingecko.api_key", "cg-invented", None)
    keyed = await service.FACTORY(svc)
    try:
        assert isinstance(keyed.alpha_vantage, AlphaVantageSource)
        assert keyed.alpha_vantage.api_key == "av-invented"
        assert isinstance(keyed.coingecko, CoinGeckoSource)
        assert keyed.coingecko.api_key == "cg-invented"
    finally:
        await keyed.aclose()


async def test_fake_pricing_fixture_patches_the_factory(
    svc: SettingsService, fake_pricing: FakePricing
) -> None:
    fake_pricing.yahoo.default_price = Decimal("7")
    async with await service.FACTORY(svc) as pricing:
        quotes = await pricing.latest([listing(av_symbol=None)])
    assert next(iter(quotes.values())).price == Decimal("7")
    assert fake_pricing.yahoo.closed


async def test_a_commit_hook_releases_the_budget_before_the_first_request(
    svc: SettingsService,
) -> None:
    fake = FakePricing()
    etf = listing()
    fake.alpha_vantage.price(etf, "10")
    pricing = fake.build(svc)
    seen: list[object] = []

    async def hook() -> None:
        # At this point nothing was requested yet and the reservation is written.
        seen.append((list(fake.alpha_vantage.calls), await svc.get(USAGE_KEY)))

    pricing.after_budget_write = hook
    await pricing.latest([etf])

    assert seen == [([], {"day": "2026-10-23", "count": 1})]


def test_exchanges_are_named_as_people_know_them() -> None:
    from finpanel.modules.investments.pricing.exchanges import exchange_name

    assert [exchange_name(c) for c in ("GER", "NMS", "LSE", "AMS", "CoinGecko")] == [
        "Xetra",
        "NASDAQ",
        "London",
        "Amsterdam",
        "Crypto",
    ]
    # A code finpanel doesn't know is shown as it is, never dropped.
    assert exchange_name("ZZZ") == "ZZZ"


async def test_a_demo_key_answer_does_not_spend_the_days_alpha_vantage_budget(
    svc: SettingsService,
) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "Information": "The **demo** API key is for demo purposes only. Please claim "
                "your free API key at (https://www.alphavantage.co/support/#api-key)."
            },
        )

    async def no_sleep(_seconds: float) -> None:
        return None

    fake = FakePricing()
    fake.yahoo.default_price = Decimal("2")
    pricing = service.Pricing(
        yahoo=fake.yahoo,
        coingecko=fake.coingecko,
        alpha_vantage=AlphaVantageSource(
            "demo", client=httpx.AsyncClient(transport=httpx.MockTransport(handler)), sleep=no_sleep
        ),
        settings=svc,
        today=lambda: TODAY,
    )
    one, two = (listing(symbol=s, yahoo_symbol=f"{s}.DE", av_symbol=f"{s}.DEX") for s in ("A", "B"))
    quotes = await pricing.latest([one, two])
    assert {q.provider for q in quotes.values()} == {"yahoo"}
    # Two asked, two counted: never the whole day's 25 for a key problem.
    assert await svc.get(USAGE_KEY) == {"day": "2026-10-23", "count": 2}


async def test_find_coin_takes_the_first_coin_with_the_ticker_from_coingecko_alone(
    svc: SettingsService,
) -> None:
    """An exchange's asset: only CoinGecko is asked, with the ticker; the first coin with that
    exact ticker (`find_coins` lists the highest market cap first), in the currency asked."""
    fake = FakePricing()
    fake.coingecko.results = [
        listing(kind="crypto", symbol="EXCX", exchange="CoinGecko", coingecko_id="excx"),
        listing(kind="crypto", symbol="EXC", exchange="CoinGecko", coingecko_id="big-exc"),
        listing(kind="crypto", symbol="EXC", exchange="CoinGecko", coingecko_id="small-exc"),
    ]
    pricing = fake.build(svc)

    found = await pricing.find_coin("exc", currency="eur")
    assert found is not None and (found.coingecko_id, found.currency) == ("big-exc", "EUR")
    assert fake.yahoo.calls == []
    assert await pricing.find_coin("NONE", currency="EUR") is None

    fake.coingecko.raise_on["search"] = [PriceUnavailable("CoinGecko did not answer")]
    with pytest.raises(PriceUnavailable):
        await pricing.find_coin("EXC", currency="EUR")
