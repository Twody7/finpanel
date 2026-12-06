"""The three price adapters against httpx.MockTransport: bodies are written here in each
provider's real response shape, with invented symbols and names. Nothing reaches the network."""

from __future__ import annotations

import itertools
import logging
from collections.abc import Callable
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest

from finpanel.modules.investments.pricing.alphavantage import AlphaVantageSource
from finpanel.modules.investments.pricing.coingecko import BASE as COINGECKO_BASE
from finpanel.modules.investments.pricing.coingecko import CoinGeckoSource
from finpanel.modules.investments.pricing.provider import (
    Listing,
    PriceRateLimited,
    PriceUnavailable,
    Quote,
)
from finpanel.modules.investments.pricing.yahoo import YahooSource

Handler = Callable[[httpx.Request], httpx.Response]


def _client(handler: Handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def _no_sleep(_seconds: float) -> None:
    return None


def _chart(symbol: str, currency: str, price: float, at: int, **extra: Any) -> dict[str, Any]:
    meta = {
        "currency": currency,
        "symbol": symbol,
        "exchangeName": "GER",
        "instrumentType": "ETF",
        "regularMarketTime": at,
        "gmtoffset": 7200,
        "timezone": "CEST",
        "exchangeTimezoneName": "Europe/Berlin",
        "regularMarketPrice": price,
        "chartPreviousClose": price,
        "dataGranularity": "1d",
        "range": "1d",
    }
    result: dict[str, Any] = {"meta": meta, **extra}
    return {"chart": {"result": [result], "error": None}}


def _yahoo_listing(**overrides: Any) -> Listing:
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


# Yahoo


async def test_yahoo_search_maps_etfs_stocks_and_exchanges() -> None:
    currencies = {"ABC.DE": "EUR", "XYZ": "USD", "LMN.L": "GBp", "FND.F": "EUR", "IDX.PA": "EUR"}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/finance/search":
            assert request.url.host == "query2.finance.yahoo.com"
            assert request.url.params["q"] == "example"
            return httpx.Response(
                200,
                json={
                    "explains": [],
                    "count": 6,
                    "quotes": [
                        {
                            "exchange": "GER",
                            "shortname": "EXAMPLE ETF",
                            "quoteType": "ETF",
                            "symbol": "ABC.DE",
                            "index": "quotes",
                            "score": 20000.0,
                            "typeDisp": "ETF",
                            "longname": "Example ETF",
                            "exchDisp": "XETRA",
                            "isYahooFinance": True,
                        },
                        {
                            "exchange": "NMS",
                            "shortname": "Example Corp",
                            "quoteType": "EQUITY",
                            "symbol": "XYZ",
                            "typeDisp": "Equity",
                            "exchDisp": "NASDAQ",
                            "isYahooFinance": True,
                        },
                        {
                            "exchange": "LSE",
                            "shortname": "Example plc",
                            "quoteType": "EQUITY",
                            "symbol": "LMN.L",
                            "longname": "Example plc",
                            "isYahooFinance": True,
                        },
                        {
                            "exchange": "FRA",
                            "shortname": "Example Fund",
                            "quoteType": "MUTUALFUND",
                            "symbol": "FND.F",
                            "isYahooFinance": True,
                        },
                        {
                            "exchange": "CCC",
                            "shortname": "Examplecoin USD",
                            "quoteType": "CRYPTOCURRENCY",
                            "symbol": "EXC-USD",
                            "isYahooFinance": True,
                        },
                        {
                            "exchange": "PAR",
                            "shortname": "Example Index",
                            "quoteType": "INDEX",
                            "symbol": "IDX.PA",
                            "isYahooFinance": True,
                        },
                    ],
                    "news": [],
                },
            )
        symbol = request.url.path.rsplit("/", 1)[-1]
        assert symbol != "EXC-USD", "crypto from Yahoo is never looked up"
        return httpx.Response(200, json=_chart(symbol, currencies[symbol], 1.0, 1_760_000_000))

    listings = await YahooSource(client=_client(handler)).search("example")

    assert listings[0] == Listing(
        kind="etf",
        name="Example ETF",
        symbol="ABC",
        exchange="GER",
        currency="EUR",
        isin=None,
        yahoo_symbol="ABC.DE",
        av_symbol="ABC.DEX",
        coingecko_id=None,
    )
    assert listings[1] == Listing(
        kind="stock",
        name="Example Corp",
        symbol="XYZ",
        exchange="NMS",
        currency="USD",
        isin=None,
        yahoo_symbol="XYZ",
        av_symbol="XYZ",
        coingecko_id=None,
    )
    # A London listing quoted in pence is a pounds listing, and Alpha Vantage gets `.LON`.
    assert (listings[2].kind, listings[2].currency, listings[2].av_symbol) == (
        "stock",
        "GBP",
        "LMN.LON",
    )
    # A suffix Alpha Vantage has no mapping for leaves it out.
    assert (listings[3].kind, listings[3].av_symbol) == ("fund", None)
    assert (listings[4].kind, listings[4].symbol, listings[4].av_symbol) == ("other", "IDX", None)
    assert len(listings) == 5


async def test_yahoo_search_by_isin_carries_the_isin() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/finance/search":
            return httpx.Response(
                200,
                json={
                    "quotes": [
                        {
                            "exchange": "GER",
                            "quoteType": "ETF",
                            "symbol": "ABC.DE",
                            "longname": "Example ETF",
                        }
                    ]
                },
            )
        return httpx.Response(200, json=_chart("ABC.DE", "EUR", 1.0, 1_760_000_000))

    listings = await YahooSource(client=_client(handler)).search(" ie00exampl01 ")
    assert listings[0].isin == "IE00EXAMPL01"


async def test_a_london_quote_in_pence_is_stored_in_pounds() -> None:
    at = 1_760_000_000

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "query2.finance.yahoo.com"
        assert request.url.path == "/v8/finance/chart/LMN.L"
        return httpx.Response(200, json=_chart("LMN.L", "GBp", 1234.5, at))

    listing = _yahoo_listing(
        kind="stock", symbol="LMN", exchange="LSE", currency="GBP", yahoo_symbol="LMN.L"
    )
    quotes = await YahooSource(client=_client(handler)).latest([listing])

    assert quotes[listing] == Quote(
        price=Decimal("12.345"),
        currency="GBP",
        as_of=datetime.fromtimestamp(at, UTC),
        provider="yahoo",
    )


async def test_yahoo_latest_omits_what_it_cannot_price_and_raises_when_nothing_can_be_asked() -> (
    None
):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/ABC.DE"):
            return httpx.Response(200, json=_chart("ABC.DE", "EUR", 101.25, 1_760_000_000))
        return httpx.Response(
            404,
            json={
                "chart": {
                    "result": None,
                    "error": {"code": "Not Found", "description": "No data found"},
                }
            },
        )

    good = _yahoo_listing()
    gone = _yahoo_listing(symbol="GONE", yahoo_symbol="GONE.DE")
    source = YahooSource(client=_client(handler))

    quotes = await source.latest([good, gone])
    assert list(quotes) == [good]
    assert quotes[good].price == Decimal("101.25")

    with pytest.raises(PriceUnavailable):
        await source.latest([_yahoo_listing(yahoo_symbol=None)])


async def test_yahoo_history_reads_daily_closes_in_pounds() -> None:
    seen: dict[str, str] = {}
    # Two sessions, opening at 08:00 London time (07:00 UTC in summer); the second has no close.
    stamps = [1_760_079_600, 1_760_166_000, 1_760_252_400]

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(
            200,
            json=_chart(
                "LMN.L",
                "GBp",
                1250.0,
                stamps[-1],
                timestamp=stamps,
                indicators={
                    "quote": [{"close": [1200.5, None, 1250.0], "open": [1, 1, 1]}],
                    "adjclose": [{"adjclose": [1100.0, None, 1150.0]}],
                },
            ),
        )

    listing = _yahoo_listing(currency="GBP", yahoo_symbol="LMN.L")
    rows = await YahooSource(client=_client(handler)).history(
        listing, date(2025, 10, 10), date(2025, 10, 12)
    )

    assert seen["interval"] == "1d"
    assert int(seen["period1"]) == int(datetime(2025, 10, 10, tzinfo=UTC).timestamp())
    assert int(seen["period2"]) == int(datetime(2025, 10, 13, tzinfo=UTC).timestamp())
    assert rows == [
        (date(2025, 10, 10), Decimal("12.005"), "GBP"),
        (date(2025, 10, 12), Decimal("12.5"), "GBP"),
    ]


async def test_yahoo_rate_limit_is_reported_without_the_url() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "30"}, text="Too Many Requests")

    with pytest.raises(PriceRateLimited) as caught:
        await YahooSource(client=_client(handler)).latest([_yahoo_listing()])
    assert caught.value.retry_after == 30
    assert "yahoo.com" not in str(caught.value)
    assert "429" in str(caught.value)


# Alpha Vantage

AV_KEY = "demo-key-123"


def _global_quote(symbol: str, price: str, day: str) -> dict[str, Any]:
    return {
        "Global Quote": {
            "01. symbol": symbol,
            "02. open": price,
            "03. high": price,
            "04. low": price,
            "05. price": price,
            "06. volume": "1000",
            "07. latest trading day": day,
            "08. previous close": price,
            "09. change": "0.0000",
            "10. change percent": "0.0000%",
        }
    }


async def test_alpha_vantage_prices_a_global_quote_in_the_listings_currency() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "www.alphavantage.co"
        assert request.url.params["function"] == "GLOBAL_QUOTE"
        symbol = request.url.params["symbol"]
        if symbol == "ABC.DEX":
            return httpx.Response(200, json=_global_quote("ABC.DEX", "101.2500", "2025-10-10"))
        if symbol == "LMN.LON":
            return httpx.Response(200, json=_global_quote("LMN.LON", "1234.5000", "2025-10-10"))
        return httpx.Response(200, json={"Global Quote": {}})

    etf = _yahoo_listing()
    london = _yahoo_listing(currency="GBP", yahoo_symbol="LMN.L", av_symbol="LMN.LON")
    unknown = _yahoo_listing(av_symbol="NOPE.DEX")
    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)

    quotes = await source.latest([etf, london, unknown])

    assert quotes[etf] == Quote(
        price=Decimal("101.2500"),
        currency="EUR",
        as_of=datetime(2025, 10, 10, 23, 59, 59, tzinfo=UTC),
        provider="alpha_vantage",
    )
    assert (quotes[london].price, quotes[london].currency) == (Decimal("12.345"), "GBP")
    assert unknown not in quotes


async def test_alpha_vantage_note_body_is_a_rate_limit() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "Note": "Thank you for using Alpha Vantage! Our standard API rate limit is "
                "25 requests per day."
            },
        )

    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceRateLimited):
        await source.latest([_yahoo_listing()])


async def test_alpha_vantage_asking_to_spread_requests_out_is_not_the_daily_limit() -> None:
    # A burst notice: spending the day's budget on it would stop Alpha Vantage until tomorrow.
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json={"Information": "Please consider spreading out your free API requests."}
        )

    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceUnavailable) as raised:
        await source.history(_yahoo_listing(), date(2025, 10, 1), date(2025, 10, 10))
    assert not isinstance(raised.value, PriceRateLimited)


async def test_alpha_vantage_history_reads_the_daily_series() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(
            200,
            json={
                "Meta Data": {"1. Information": "Daily Prices", "2. Symbol": "ABC.DEX"},
                "Time Series (Daily)": {
                    "2025-10-13": {"1. open": "1", "4. close": "103.0000", "5. volume": "1"},
                    "2025-10-10": {"1. open": "1", "4. close": "102.5000", "5. volume": "1"},
                    "2025-10-09": {"1. open": "1", "4. close": "101.0000", "5. volume": "1"},
                    "2025-10-08": {"1. open": "1", "4. close": "100.0000", "5. volume": "1"},
                },
            },
        )

    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    rows = await source.history(_yahoo_listing(), date(2025, 10, 9), date(2025, 10, 10))

    assert (seen["function"], seen["symbol"], seen["outputsize"]) == (
        "TIME_SERIES_DAILY",
        "ABC.DEX",
        "full",
    )
    assert rows == [
        (date(2025, 10, 9), Decimal("101.0000"), "EUR"),
        (date(2025, 10, 10), Decimal("102.5000"), "EUR"),
    ]


async def test_alpha_vantage_asks_for_the_compact_series_when_the_range_is_recent() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json={"Time Series (Daily)": {}})

    source = AlphaVantageSource(
        AV_KEY,
        client=_client(handler),
        sleep=_no_sleep,
        now=lambda: datetime(2025, 10, 20, 12, tzinfo=UTC),
    )
    assert await source.history(_yahoo_listing(), date(2025, 9, 1), date(2025, 10, 10)) == []
    assert seen["outputsize"] == "compact"


async def test_alpha_vantage_spaces_its_requests() -> None:
    sleeps: list[float] = []

    async def sleep(seconds: float) -> None:
        sleeps.append(seconds)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, json=_global_quote(request.url.params["symbol"], "1.0", "2025-10-10")
        )

    clock = itertools.chain([100.0, 100.2], itertools.repeat(101.5))
    source = AlphaVantageSource(
        AV_KEY, client=_client(handler), sleep=sleep, monotonic=lambda: next(clock)
    )
    await source.latest([_yahoo_listing(), _yahoo_listing(av_symbol="DEF.DEX")])

    assert len(sleeps) == 1
    assert sleeps[0] == pytest.approx(source.spacing - 0.2)


async def test_the_alpha_vantage_key_never_reaches_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "www.alphavantage.co":
            assert request.url.params["apikey"] == AV_KEY
            return httpx.Response(500)
        return httpx.Response(200, json=_chart("ABC.DE", "EUR", 1.0, 1_760_000_000))

    av = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    assert await av.latest([_yahoo_listing()]) == {}
    with pytest.raises(PriceUnavailable) as caught:
        await av.history(_yahoo_listing(), date(2025, 10, 1), date(2025, 10, 10))
    assert AV_KEY not in str(caught.value)
    # The capture works: a host that carries nothing of the household's still logs.
    async with _client(lambda request: httpx.Response(200)) as other:
        await other.get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml")
    assert "www.ecb.europa.eu" in caplog.text

    assert AV_KEY not in caplog.text
    assert "alphavantage" not in caplog.text


async def test_yahoo_finds_in_one_request_and_reads_a_currency_only_when_asked() -> None:
    """An import reads only the results that can matter (Ruling 87): finding is the search
    alone; each currency is one chart read, made when a result is completed."""
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        if request.url.path == "/v1/finance/search":
            quotes = [
                {"symbol": f"AB{i}.DE", "quoteType": "ETF", "longname": "Ab", "exchange": "GER"}
                for i in range(3)
            ]
            return httpx.Response(200, json={"quotes": quotes})
        return httpx.Response(200, json=_chart("AB0.DE", "EUR", 1.0, 1_760_000_000))

    yahoo = YahooSource(client=_client(handler))
    hits = await yahoo.find("IE00AAAA0001")
    assert [h.yahoo_symbol for h in hits] == ["AB0.DE", "AB1.DE", "AB2.DE"]
    assert all(h.isin == "IE00AAAA0001" and h.currency is None for h in hits)
    assert paths == ["/v1/finance/search"]
    listing = await yahoo.complete(hits[0])
    assert listing is not None and (listing.currency, listing.isin) == ("EUR", "IE00AAAA0001")
    assert paths == ["/v1/finance/search", "/v8/finance/chart/AB0.DE"]


async def test_what_the_household_holds_never_reaches_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """httpx logs each request line, URL and query included: a search for an ISIN (a broker
    import sends one per line), a chart call's ticker, a coin's id, a logo URL's symbol. None
    of them reaches the log (`investments.quiet`)."""
    from finpanel.modules.investments.logos import coingecko as coin_logos
    from finpanel.modules.investments.logos import fmp

    caplog.set_level(logging.DEBUG)
    isin = "IE00SECRET01"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/finance/search":
            quote = {"symbol": "SCRT.DE", "quoteType": "ETF", "longname": "Secret World ETF"}
            return httpx.Response(200, json={"quotes": [{**quote, "exchange": "GER"}]})
        if request.url.path.startswith("/v8/finance/chart/"):
            return httpx.Response(200, json=_chart("SCRT.DE", "EUR", 1.0, 1_760_000_000))
        return httpx.Response(200)

    (found,) = await YahooSource(client=_client(handler)).search(isin)
    assert found.yahoo_symbol == "SCRT.DE"
    async with _client(handler) as client:
        for url in (
            f"{COINGECKO_BASE}/simple/price?ids=secret-coin&vs_currencies=eur",
            f"{fmp.BASE}SCRT.png",
            *(
                f"https://{host}/coins/images/1/large/secret-coin.png"
                for host in coin_logos.IMAGE_HOSTS
            ),
            "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml",
        ):
            await client.get(url)
    # The capture works: the ECB's line is there.
    assert "www.ecb.europa.eu" in caplog.text
    for held in (
        isin,
        "SCRT",
        "Secret",
        "secret-coin",
        "yahoo",
        "coingecko",
        "financialmodelingprep",
    ):
        assert held not in caplog.text


async def test_alpha_vantage_transport_errors_carry_no_url() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot reach {request.url}")

    av = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceUnavailable) as caught:
        await av.history(_yahoo_listing(), date(2025, 10, 1), date(2025, 10, 10))
    assert AV_KEY not in str(caught.value)
    assert "alphavantage" not in str(caught.value)


# CoinGecko


def _coin(cid: str, name: str, symbol: str, rank: int | None) -> dict[str, Any]:
    return {
        "id": cid,
        "name": name,
        "api_symbol": cid,
        "symbol": symbol,
        "market_cap_rank": rank,
        "thumb": "https://example.invalid/thumb.png",
        "large": "https://example.invalid/large.png",
    }


async def test_coingecko_search_lists_coins() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v3/search"
        assert request.url.params["query"] == "example"
        return httpx.Response(
            200,
            json={
                "coins": [
                    _coin("examplecoin", "Examplecoin", "EXC", 12),
                    _coin("example-token", "Example Token", "ext", None),
                ],
                "exchanges": [],
                "icos": [],
                "categories": [],
                "nfts": [],
            },
        )

    listings = await CoinGeckoSource(None, client=_client(handler)).search("example")
    assert listings == [
        Listing(
            kind="crypto",
            name="Examplecoin",
            symbol="EXC",
            exchange="CoinGecko",
            currency="USD",
            isin=None,
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id="examplecoin",
        ),
        Listing(
            kind="crypto",
            name="Example Token",
            symbol="EXT",
            exchange="CoinGecko",
            currency="USD",
            isin=None,
            yahoo_symbol=None,
            av_symbol=None,
            coingecko_id="example-token",
        ),
    ]


def _crypto(cid: str, symbol: str, currency: str) -> Listing:
    return Listing(
        kind="crypto",
        name=cid.title(),
        symbol=symbol,
        exchange="CoinGecko",
        currency=currency,
        isin=None,
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id=cid,
    )


async def test_coingecko_sends_the_demo_key_as_a_header_and_prices_in_the_quote_currency() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert request.url.path == "/api/v3/simple/price"
        currency = request.url.params["vs_currencies"]
        ids = request.url.params["ids"].split(",")
        return httpx.Response(
            200,
            content=(
                "{"
                + ",".join(
                    f'"{i}": {{"{currency}": 1234.56, "last_updated_at": 1760000000}}' for i in ids
                )
                + "}"
            ).encode(),
            headers={"content-type": "application/json"},
        )

    coin_eur = _crypto("examplecoin", "EXC", "EUR")
    coin_usd = _crypto("examplecoin", "EXC", "USD")
    other_eur = _crypto("othercoin", "OTC", "EUR")
    quotes = await CoinGeckoSource("cg-demo-1", client=_client(handler)).latest(
        [coin_eur, coin_usd, other_eur]
    )

    assert all(r.headers["x-cg-demo-api-key"] == "cg-demo-1" for r in seen)
    assert all("cg-demo-1" not in str(r.url) for r in seen)
    assert sorted(r.url.params["vs_currencies"] for r in seen) == ["eur", "usd"]
    assert quotes[coin_eur] == Quote(
        price=Decimal("1234.56"),
        currency="EUR",
        as_of=datetime.fromtimestamp(1_760_000_000, UTC),
        provider="coingecko",
    )
    assert quotes[coin_usd].currency == "USD"
    assert other_eur in quotes


async def test_coingecko_without_a_key_uses_the_public_api_with_no_key_header() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.coingecko.com"
        assert "x-cg-demo-api-key" not in request.headers
        return httpx.Response(200, json={"examplecoin": {"eur": 2.5}})

    coin = _crypto("examplecoin", "EXC", "EUR")
    quotes = await CoinGeckoSource(None, client=_client(handler)).latest([coin])
    assert quotes[coin].price == Decimal("2.5")


async def test_coingecko_tiny_prices_keep_every_decimal() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b'{"pepe-example": {"eur": 0.0000042, "last_updated_at": 1760000000}}',
            headers={"content-type": "application/json"},
        )

    pepe = _crypto("pepe-example", "PEPE", "EUR")
    quotes = await CoinGeckoSource(None, client=_client(handler)).latest([pepe])
    assert quotes[pepe].price == Decimal("0.0000042")
    assert str(quotes[pepe].price) == "0.0000042"


async def test_coingecko_rate_limit() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "60"}, json={"status": {}})

    with pytest.raises(PriceRateLimited) as caught:
        await CoinGeckoSource(None, client=_client(handler)).latest(
            [_crypto("examplecoin", "EXC", "EUR")]
        )
    assert caught.value.retry_after == 60


async def test_coingecko_history_is_one_close_per_day_in_range() -> None:
    """A daily point at 00:00 UTC is the close of the day before it."""
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/v3/coins/examplecoin/market_chart"
        seen.update(dict(request.url.params))
        day = 86_400_000
        base = int(datetime(2025, 10, 8, tzinfo=UTC).timestamp() * 1000)
        return httpx.Response(
            200,
            json={
                "prices": [
                    [base, 10.0],  # 7 October's close
                    [base + day, 11.5],  # 8 October's
                    [base + 2 * day, 12.25],  # 9 October's
                    [base + 2 * day + 3_600_000, 12.5],  # not at midnight: no close
                    [base + 3 * day, 13.0],  # 10 October's close
                    [base + 4 * day, 14.0],  # 11 October's: out of range
                ],
                "market_caps": [],
                "total_volumes": [],
            },
        )

    source = CoinGeckoSource(None, client=_client(handler), today=lambda: date(2025, 10, 20))
    rows = await source.history(
        _crypto("examplecoin", "EXC", "EUR"), date(2025, 10, 9), date(2025, 10, 10)
    )

    assert (seen["vs_currency"], seen["interval"], seen["days"]) == ("eur", "daily", "12")
    assert rows == [
        (date(2025, 10, 9), Decimal("12.25"), "EUR"),
        (date(2025, 10, 10), Decimal("13.0"), "EUR"),
    ]


async def test_coingecko_history_leaves_out_todays_latest_price() -> None:
    """The one point that isn't at midnight is the price now, not a close: history is closes
    only, and today's price comes from the refresh."""
    day = 86_400_000
    midnight = int(datetime(2025, 10, 20, tzinfo=UTC).timestamp() * 1000)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"prices": [[midnight, 20.0], [midnight + day // 2, 21.0]]})

    source = CoinGeckoSource(None, client=_client(handler), today=lambda: date(2025, 10, 20))
    rows = await source.history(
        _crypto("examplecoin", "EXC", "EUR"), date(2025, 10, 19), date(2025, 10, 20)
    )
    assert rows == [(date(2025, 10, 19), Decimal("20.0"), "EUR")]


# Alpha Vantage's 200 answers that aren't prices


@pytest.mark.parametrize(
    "error",
    [
        "the parameter apikey is invalid or missing. Please claim your free API key on "
        "(https://www.alphavantage.co/support/#api-key). It should take less than 20 seconds.",
        "Invalid API key. Please check the apikey parameter.",
    ],
)
async def test_alpha_vantage_refusing_the_key_is_not_an_unknown_symbol(
    error: str, caplog: pytest.LogCaptureFixture
) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"Error Message": error})

    caplog.set_level(logging.WARNING, logger="finpanel.investments")
    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceUnavailable, match="^Alpha Vantage refused the key$"):
        await source.history(_yahoo_listing(), date(2025, 10, 1), date(2025, 10, 10))
    assert any(
        r.levelno == logging.WARNING and "refused the key" in r.getMessage() for r in caplog.records
    )
    assert AV_KEY not in caplog.text


async def test_alpha_vantage_unknown_symbol_is_still_unavailable() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "Error Message": "Invalid API call. Please retry or visit the documentation "
                "(https://www.alphavantage.co/documentation/) for TIME_SERIES_DAILY."
            },
        )

    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceUnavailable, match="does not know this symbol"):
        await source.history(_yahoo_listing(), date(2025, 10, 1), date(2025, 10, 10))


@pytest.mark.parametrize(
    "information",
    [
        "The **demo** API key is for demo purposes only. Please claim your free API key at "
        "(https://www.alphavantage.co/support/#api-key) to explore our full API offerings.",
        "Thank you for using Alpha Vantage! The outputsize=full parameter value is a premium "
        "feature for the TIME_SERIES_DAILY endpoint. You may subscribe to any of the premium "
        "plans at https://www.alphavantage.co/premium/ to instantly unlock all premium features",
    ],
)
async def test_alpha_vantage_demo_or_premium_information_is_not_the_daily_limit(
    information: str,
) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"Information": information})

    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceUnavailable) as raised:
        await source.history(_yahoo_listing(), date(2025, 10, 1), date(2025, 10, 10))
    assert not isinstance(raised.value, PriceRateLimited)


async def test_alpha_vantage_daily_limit_information_is_a_rate_limit() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "Information": "We have detected your API key as EXAMPLE and our standard API "
                "rate limit is 25 requests per day. Please subscribe to any of the premium "
                "plans at https://www.alphavantage.co/premium/ to instantly remove all daily "
                "rate limits."
            },
        )

    source = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    with pytest.raises(PriceRateLimited):
        await source.latest([_yahoo_listing()])


# Listings held to what finpanel can store


async def test_yahoo_search_trims_long_names_and_drops_listings_it_cannot_store() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/finance/search":
            return httpx.Response(
                200,
                json={
                    "quotes": [
                        {
                            "exchange": "GER",
                            "quoteType": "ETF",
                            "symbol": "ABC.DE",
                            "longname": "Example " + "x" * 200,
                        },
                        # No exchange anywhere: nothing to tell its market by.
                        {"exchange": "", "quoteType": "ETF", "symbol": "NOX.DE"},
                        {"exchange": "GER", "quoteType": "ETF", "symbol": "L" * 33 + ".DE"},
                    ]
                },
            )
        symbol = request.url.path.rsplit("/", 1)[-1]
        chart = _chart(symbol, "EUR", 1.0, 1_760_000_000)
        chart["chart"]["result"][0]["meta"]["exchangeName"] = ""
        return httpx.Response(200, json=chart)

    listings = await YahooSource(client=_client(handler)).search("example")
    assert [item.symbol for item in listings] == ["ABC"]
    assert listings[0].name == ("Example " + "x" * 200)[:140]


async def test_coingecko_search_trims_long_names_and_drops_coins_it_cannot_store() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "coins": [
                    _coin("examplecoin", "Example " + "c" * 200, "EXC", 12),
                    _coin("long-ticker", "Long ticker", "T" * 33, None),
                    _coin("x" * 81, "Long id", "LID", None),
                ]
            },
        )

    listings = await CoinGeckoSource(None, client=_client(handler)).search("example")
    assert [item.coingecko_id for item in listings] == ["examplecoin"]
    assert listings[0].name == ("Example " + "c" * 200)[:140]


# The port's own checks


def test_a_listing_with_an_unknown_kind_or_currency_is_refused() -> None:
    with pytest.raises(PriceUnavailable):
        _yahoo_listing(kind="bond")
    for currency in ("usd", "EURO", "", "GBp"):
        with pytest.raises(PriceUnavailable):
            _yahoo_listing(currency=currency)


@pytest.mark.parametrize(
    "price",
    [Decimal("0"), Decimal("-1"), Decimal("NaN"), Decimal("Infinity"), 12.5, Decimal("4E-11")],
)
def test_a_quote_that_is_no_price_is_refused(price: Any) -> None:
    with pytest.raises(PriceUnavailable):
        Quote(price, "EUR", datetime(2026, 10, 23, 12, tzinfo=UTC), "yahoo")


def test_a_quote_without_a_time_zone_is_refused() -> None:
    with pytest.raises(PriceUnavailable):
        Quote(Decimal("1"), "EUR", datetime(2026, 10, 23, 12), "yahoo")


async def test_coingecko_finds_a_ticker_highest_market_cap_first_and_search_keeps_its_order() -> (
    None
):
    """A ticker two coins share (an exchange's asset code names only the ticker): `find_coins`
    lists those with exactly that ticker, the higher market cap (rank 1) first and coins
    without a rank last. The add-a-holding search keeps CoinGecko's own order (Ruling 103)."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "coins": [
                    _coin("unranked-exc", "Unranked", "EXC", None),
                    _coin("exc-wrapped", "Wrapped Example", "WEXC", 2),
                    _coin("small-exc", "Small Example", "EXC", 900),
                    _coin("big-exc", "Big Example", "exc", 3),
                ]
            },
        )

    source = CoinGeckoSource(None, client=_client(handler))
    found = await source.find_coins("exc")
    assert [x.coingecko_id for x in found] == ["big-exc", "small-exc", "unranked-exc"]
    searched = await source.search("EXC")
    assert [x.coingecko_id for x in searched] == [
        "unranked-exc",
        "exc-wrapped",
        "small-exc",
        "big-exc",
    ]


# A provider's numbers out of every sane range (O-1): `1e999999999` parses as a finite Decimal,
# and int() of it would hold the event loop for hours; a timestamp past the year 9999 makes
# datetime raise OverflowError, which is no PriceError and failed the whole run.


@pytest.mark.parametrize(
    "raw",
    ["1e999999999", "-1e999999999", "1e-999999999", "1" * 5000, "0." + "1" * 5000],
    ids=["huge", "huge-negative", "tiny", "long", "long-fraction"],
)
def test_a_provider_number_out_of_range_is_no_number(raw: str) -> None:
    from finpanel.modules.investments.pricing._common import decimal

    assert decimal(Decimal(raw)) is None
    assert decimal(raw) is None


def test_a_provider_zero_is_zero_whatever_its_exponent() -> None:
    from finpanel.modules.investments.pricing._common import decimal

    assert decimal(Decimal("0E-999999999")) == 0
    assert decimal(Decimal("0E-999999999")).as_tuple().exponent == 0  # type: ignore[union-attr]


BAD_STAMPS = ["1e999999999", "1e20", "-5", "0"]


@pytest.mark.parametrize("stamp", BAD_STAMPS)
async def test_yahoo_quote_with_an_impossible_time_is_left_out(stamp: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/BAD.DE"):
            body = (
                b'{"chart": {"result": [{"meta": {"currency": "EUR", "regularMarketPrice": 5,'
                b' "regularMarketTime": ' + stamp.encode() + b"}}]}}"
            )
            return httpx.Response(200, content=body)
        return httpx.Response(200, json=_chart("ABC.DE", "EUR", 101.25, 1_760_000_000))

    good = _yahoo_listing()
    bad = _yahoo_listing(symbol="BAD", yahoo_symbol="BAD.DE")
    quotes = await YahooSource(client=_client(handler)).latest([good, bad])
    assert list(quotes) == [good]


@pytest.mark.parametrize("stamp", BAD_STAMPS)
async def test_yahoo_history_skips_an_impossible_time(stamp: str) -> None:
    good = 1_760_079_600

    def handler(_request: httpx.Request) -> httpx.Response:
        body = (
            b'{"chart": {"result": [{"meta": {"currency": "EUR", "gmtoffset": 0},'
            b' "timestamp": [' + stamp.encode() + b", " + str(good).encode() + b"],"
            b' "indicators": {"quote": [{"close": [1.5, 2.5]}]}}]}}'
        )
        return httpx.Response(200, content=body)

    rows = await YahooSource(client=_client(handler)).history(
        _yahoo_listing(), date(2025, 10, 10), date(2025, 10, 10)
    )
    assert rows == [(date(2025, 10, 10), Decimal("2.5"), "EUR")]


async def test_yahoo_history_skips_an_impossible_offset() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        body = (
            b'{"chart": {"result": [{"meta": {"currency": "EUR", "gmtoffset": 1e20},'
            b' "timestamp": [1760079600], "indicators": {"quote": [{"close": [1.5]}]}}]}}'
        )
        return httpx.Response(200, content=body)

    rows = await YahooSource(client=_client(handler)).history(
        _yahoo_listing(), date(2025, 10, 10), date(2025, 10, 10)
    )
    assert rows == []


@pytest.mark.parametrize("stamp", BAD_STAMPS[:3])
async def test_coingecko_quote_with_an_impossible_time_is_left_out(stamp: str) -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        body = (
            b'{"badcoin": {"eur": 2.5, "last_updated_at": ' + stamp.encode() + b"},"
            b' "goodcoin": {"eur": 3.5, "last_updated_at": 1760000000}}'
        )
        return httpx.Response(200, content=body)

    bad, good = _crypto("badcoin", "BAD", "EUR"), _crypto("goodcoin", "GD", "EUR")
    quotes = await CoinGeckoSource(None, client=_client(handler)).latest([bad, good])
    assert list(quotes) == [good]


@pytest.mark.parametrize("stamp", BAD_STAMPS)
async def test_coingecko_history_skips_an_impossible_time(stamp: str) -> None:
    midnight = int(datetime(2025, 10, 20, tzinfo=UTC).timestamp() * 1000)

    def handler(_request: httpx.Request) -> httpx.Response:
        points = b"[[" + stamp.encode() + b", 1.0], [" + str(midnight).encode() + b", 2.0]]"
        body = b'{"prices": ' + points + b"}"
        return httpx.Response(200, content=body)

    source = CoinGeckoSource(None, client=_client(handler), today=lambda: date(2025, 10, 20))
    rows = await source.history(
        _crypto("examplecoin", "EXC", "EUR"), date(2025, 10, 19), date(2025, 10, 20)
    )
    assert rows == [(date(2025, 10, 19), Decimal("2.0"), "EUR")]


# A compromised source's gzip bomb (O-3): a valid answer padded to 6 MB once decoded, a few KB
# on the wire. Each JSON source takes at most 5 MB.


def _padded(answer: dict[str, Any]) -> httpx.Response:
    import gzip
    import json

    body = json.dumps({**answer, "pad": "0" * 6_000_000}).encode()
    return httpx.Response(200, content=gzip.compress(body), headers={"Content-Encoding": "gzip"})


async def test_a_yahoo_answer_too_large_once_decoded_is_no_answer() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return _padded(_chart("ABC.DE", "EUR", 101.25, 1_760_000_000))

    assert await YahooSource(client=_client(handler)).latest([_yahoo_listing()]) == {}


async def test_a_coingecko_answer_too_large_once_decoded_is_no_answer() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return _padded({"examplecoin": {"eur": 2.5}})

    coin = _crypto("examplecoin", "EXC", "EUR")
    assert await CoinGeckoSource(None, client=_client(handler)).latest([coin]) == {}


async def test_an_alpha_vantage_answer_too_large_once_decoded_is_no_answer() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _padded(_global_quote("ABC.DEX", "101.2500", "2025-10-10"))

    av = AlphaVantageSource(AV_KEY, client=_client(handler), sleep=_no_sleep)
    assert await av.latest([_yahoo_listing()]) == {}
