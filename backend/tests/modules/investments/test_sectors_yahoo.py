"""Yahoo's sectors: the cookie and crumb, the quoteSummary answer read into finpanel's sectors,
and what never reaches the log. Bodies are written in Yahoo's response shape with invented
symbols; everything goes through httpx.MockTransport, never the network."""

from __future__ import annotations

import logging
from decimal import Decimal
from typing import Any

import httpx
import pytest

from finpanel.modules.investments.pricing.provider import (
    SECTORS,
    PriceRateLimited,
    PriceUnavailable,
    exact_weights,
)
from finpanel.modules.investments.pricing.yahoo import YahooSource
from tests.modules.investments.conftest import listing as make_listing

SUMMARY = "/v10/finance/quoteSummary/"


def _pct(raw: str) -> dict[str, Any]:
    """A figure as quoteSummary sends it: the number and its display."""
    return {"raw": Decimal(raw), "fmt": f"{Decimal(raw) * 100:.2f}%"}


def _fund(weights: dict[str, str], *, stock: str | None = "1", bond: str = "0") -> dict[str, Any]:
    top: dict[str, Any] = {
        "maxAge": 1,
        "bondPosition": _pct(bond),
        "cashPosition": _pct("0"),
        "sectorWeightings": [{key: _pct(value)} for key, value in weights.items()],
    }
    if stock is not None:
        top["stockPosition"] = _pct(stock)
    return {"topHoldings": top, "assetProfile": {"maxAge": 86400}}


def _stock(sector: str, key: str | None = None) -> dict[str, Any]:
    profile: dict[str, Any] = {"sector": sector, "industry": "Invented industry", "maxAge": 86400}
    if key is not None:
        profile["sectorKey"] = key
    return {"assetProfile": profile}


def _summary(result: dict[str, Any]) -> dict[str, Any]:
    return {"quoteSummary": {"result": [result], "error": None}}


NOT_FOUND = {
    "quoteSummary": {
        "result": None,
        "error": {"code": "Not Found", "description": "No fundamentals data found"},
    }
}
INVALID_CRUMB = {
    "finance": {"result": None, "error": {"code": "Unauthorized", "description": "Invalid Crumb"}}
}


class FakeYahoo:
    """fc.yahoo.com hands out a cookie; getcrumb a crumb for it; quoteSummary answers only with
    the latest crumb and the cookie. `answers` holds, by symbol, a body (200) or a status code,
    or by (symbol, modules) for one set of modules."""

    def __init__(self, answers: dict[Any, Any], crumbs: tuple[str, ...] = ("crumb-1", "crumb-2")):
        self.answers = answers
        self.crumbs = list(crumbs)
        self.valid: str | None = None
        self.requests: list[httpx.Request] = []

    def expire(self) -> None:
        self.valid = None

    def count(self, part: str) -> int:
        return sum(1 for r in self.requests if part in str(r.url))

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        cookie = request.headers.get("cookie", "")
        if request.url.host == "fc.yahoo.com":
            return httpx.Response(
                404, headers={"Set-Cookie": "A3=jar-value; Domain=.yahoo.com; Path=/; Secure"}
            )
        if request.url.path == "/v1/test/getcrumb":
            # The crumb is plain text: Yahoo answers 406 to a request that accepts JSON only
            # (seen live, 2026-11-10).
            if request.headers.get("accept", "*/*") == "application/json":
                return httpx.Response(406)
            if "A3=jar-value" not in cookie:
                return httpx.Response(401)
            self.valid = self.crumbs.pop(0)
            return httpx.Response(200, text=self.valid)
        assert request.url.host == "query1.finance.yahoo.com"
        assert request.url.path.startswith(SUMMARY)
        if request.url.params.get("crumb") != self.valid or "A3=jar-value" not in cookie:
            return httpx.Response(401, json=INVALID_CRUMB)
        symbol = request.url.path.removeprefix(SUMMARY)
        modules = request.url.params["modules"]
        answer = self.answers.get((symbol, modules), self.answers.get(symbol, 404))
        if isinstance(answer, int):
            return httpx.Response(answer, json=NOT_FOUND if answer == 404 else {})
        return httpx.Response(200, json=_jsonable(_summary(answer)))


def _jsonable(value: Any) -> Any:
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_jsonable(v) for v in value]
    return value


def _source(fake: FakeYahoo) -> YahooSource:
    def never(request: httpx.Request) -> httpx.Response:
        raise AssertionError("a price or search call made while reading sectors")

    return YahooSource(
        client=httpx.AsyncClient(transport=httpx.MockTransport(never)),
        profile_client=httpx.AsyncClient(transport=httpx.MockTransport(fake)),
    )


def _etf(symbol: str = "ABC.DE", kind: str = "etf") -> Any:
    return make_listing(kind=kind, yahoo_symbol=symbol)


def _d(weights: dict[str, str]) -> dict[str, Decimal]:
    return {key: Decimal(value) for key, value in weights.items()}


# Reading the answer


@pytest.mark.parametrize(
    ("sector", "key", "expected"),
    [
        ("Technology", "technology", "technology"),
        ("Financial Services", "financial-services", "financials"),
        ("Consumer Cyclical", "consumer-cyclical", "consumer_discretionary"),
        ("Consumer Defensive", "consumer-defensive", "consumer_staples"),
        ("Healthcare", "healthcare", "health_care"),
        ("Basic Materials", "basic-materials", "materials"),
        ("Real Estate", "real-estate", "real_estate"),
        ("Communication Services", "communication-services", "communication_services"),
        ("Industrials", None, "industrials"),
        ("Energy", None, "energy"),
        ("Utilities", None, "utilities"),
    ],
)
async def test_a_stock_is_all_in_its_sector(sector: str, key: str | None, expected: str) -> None:
    fake = FakeYahoo({"STK": _stock(sector, key)})
    found = await _source(fake).sectors(make_listing(kind="stock", yahoo_symbol="STK"))
    assert found == {expected: Decimal(1)}


async def test_a_sector_finpanel_does_not_know_is_no_data() -> None:
    fake = FakeYahoo({"STK": _stock("Something new")})
    assert await _source(fake).sectors(make_listing(kind="stock", yahoo_symbol="STK")) is None


async def test_a_funds_weights_are_scaled_by_its_stocks_and_the_rest_is_bonds_and_cash() -> None:
    weights = {"technology": "0.5", "financial_services": "0.3", "healthcare": "0.2"}
    fake = FakeYahoo({"ABC.DE": _fund(weights, stock="0.9", bond="0.08")})
    found = await _source(fake).sectors(_etf())
    assert found == _d(
        {"technology": "0.45", "financials": "0.27", "health_care": "0.18", "bonds_cash": "0.1"}
    )
    assert sum(found.values()) == 1


async def test_every_yahoo_fund_key_has_its_sector() -> None:
    yahoo = (
        "basic_materials consumer_cyclical financial_services realestate consumer_defensive "
        "healthcare technology industrials energy utilities communication_services"
    ).split()
    fake = FakeYahoo({"ABC.DE": _fund(dict.fromkeys(yahoo, "0.0625"), stock="1")})
    found = await _source(fake).sectors(_etf())
    assert found is not None
    assert set(found) == set(SECTORS) - {"crypto", "bonds_cash", "unknown"}
    assert sum(found.values()) == 1


async def test_weights_are_kept_to_six_places_and_add_up_to_exactly_one() -> None:
    third = "0.333333333"
    fake = FakeYahoo({"ABC.DE": _fund({"technology": third, "energy": third, "utilities": third})})
    found = await _source(fake).sectors(_etf())
    assert found is not None and sum(found.values()) == 1
    assert sorted(found.values()) == [Decimal("0.333333"), Decimal("0.333333"), Decimal("0.333334")]


@pytest.mark.parametrize("stock", ["0", None])
async def test_a_bond_fund_is_all_bonds_and_cash(stock: str | None) -> None:
    fake = FakeYahoo({"BND.DE": _fund({}, stock=stock, bond="0.97")})
    assert await _source(fake).sectors(_etf("BND.DE")) == {"bonds_cash": Decimal(1)}


@pytest.mark.parametrize(
    "top",
    [
        # Every position at nothing, and no weights: Yahoo says nothing of what it holds.
        {"stockPosition": _pct("0"), "bondPosition": _pct("0"), "cashPosition": _pct("0")},
        {"maxAge": 1, "sectorWeightings": []},
        {"maxAge": 1},
    ],
    ids=["all-zero", "empty-weights", "nothing"],
)
async def test_a_fund_with_no_positions_and_no_weights_is_no_data(top: dict[str, Any]) -> None:
    fake = FakeYahoo({"GLD.DE": {"topHoldings": top, "assetProfile": {"maxAge": 86400}}})
    assert await _source(fake).sectors(_etf("GLD.DE")) is None


async def test_a_funds_stocks_with_no_sectors_are_unknown() -> None:
    fake = FakeYahoo({"MIX.DE": _fund({}, stock="0.6", bond="0.4")})
    assert await _source(fake).sectors(_etf("MIX.DE")) == _d(
        {"unknown": "0.6", "bonds_cash": "0.4"}
    )


async def test_weights_without_a_stock_position_keep_their_own_remainder() -> None:
    fake = FakeYahoo({"ABC.DE": _fund({"technology": "0.7", "energy": "0.2"}, stock=None)})
    found = await _source(fake).sectors(_etf())
    assert found == _d({"technology": "0.7", "energy": "0.2", "bonds_cash": "0.1"})


async def test_a_listing_yahoo_knows_nothing_about_is_no_data() -> None:
    fake = FakeYahoo({})
    assert await _source(fake).sectors(_etf("NONE.DE")) is None


async def test_asked_for_both_and_refused_it_asks_for_the_one_that_fits_the_kind() -> None:
    """A stock has no topHoldings and Yahoo may refuse the pair: the stock's own module is then
    asked alone, once."""
    both = "assetProfile,topHoldings"
    fake = FakeYahoo({("STK", both): 404, ("STK", "assetProfile"): _stock("Energy")})
    found = await _source(fake).sectors(make_listing(kind="stock", yahoo_symbol="STK"))
    assert found == {"energy": Decimal(1)}
    modules = [r.url.params["modules"] for r in fake.requests if SUMMARY in r.url.path]
    assert modules == [both, "assetProfile"]


async def test_a_listing_with_no_yahoo_symbol_is_never_asked() -> None:
    fake = FakeYahoo({})
    with pytest.raises(PriceUnavailable):
        await _source(fake).sectors(make_listing(yahoo_symbol=None))
    assert fake.requests == []


# The crumb


async def test_the_crumb_is_fetched_once_with_the_cookie_and_reused() -> None:
    fake = FakeYahoo({"ABC.DE": _fund({"technology": "1"}), "STK": _stock("Energy")})
    source = _source(fake)
    await source.sectors(_etf())
    await source.sectors(make_listing(kind="stock", yahoo_symbol="STK"))
    assert (fake.count("fc.yahoo.com"), fake.count("getcrumb")) == (1, 1)
    summaries = [r for r in fake.requests if SUMMARY in r.url.path]
    assert [r.url.params["crumb"] for r in summaries] == ["crumb-1", "crumb-1"]


async def test_a_refused_crumb_is_fetched_again_once() -> None:
    fake = FakeYahoo({"ABC.DE": _fund({"technology": "1"})})
    source = _source(fake)
    await source.sectors(_etf())
    fake.expire()
    assert await source.sectors(_etf()) == {"technology": Decimal(1)}
    assert (fake.count("fc.yahoo.com"), fake.count("getcrumb")) == (2, 2)
    last = [r for r in fake.requests if SUMMARY in r.url.path][-1]
    assert last.url.params["crumb"] == "crumb-2"


async def test_a_crumb_refused_twice_is_no_answer_not_a_loop() -> None:
    fake = FakeYahoo({"ABC.DE": _fund({"technology": "1"})}, crumbs=("c1", "c2", "c3"))
    original = fake.__call__

    def always_refused(request: httpx.Request) -> httpx.Response:
        if SUMMARY in request.url.path:
            fake.requests.append(request)
            return httpx.Response(401, json=INVALID_CRUMB)
        return original(request)

    source = YahooSource(
        client=httpx.AsyncClient(transport=httpx.MockTransport(original)),
        profile_client=httpx.AsyncClient(transport=httpx.MockTransport(always_refused)),
    )
    with pytest.raises(PriceUnavailable):
        await source.sectors(_etf())
    assert sum(1 for r in fake.requests if SUMMARY in r.url.path) == 2


async def test_four_at_once_ask_for_one_crumb() -> None:
    import asyncio

    fake = FakeYahoo({f"S{i}.DE": _fund({"energy": "1"}) for i in range(4)})
    source = _source(fake)
    found = await asyncio.gather(*(source.sectors(_etf(f"S{i}.DE")) for i in range(4)))
    assert all(f == {"energy": Decimal(1)} for f in found)
    assert fake.count("getcrumb") == 1


@pytest.mark.parametrize("where", ["getcrumb", "summary"])
async def test_yahoo_saying_too_many_is_a_rate_limit(where: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "fc.yahoo.com":
            return httpx.Response(404)
        if request.url.path == "/v1/test/getcrumb":
            if where == "getcrumb":
                return httpx.Response(429, headers={"Retry-After": "30"})
            return httpx.Response(200, text="crumb")
        return httpx.Response(429)

    source = YahooSource(profile_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    with pytest.raises(PriceRateLimited) as caught:
        await source.sectors(_etf())
    if where == "getcrumb":
        assert caught.value.retry_after == 30
    await source.aclose()


async def test_no_crumb_is_no_answer() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/test/getcrumb":
            return httpx.Response(200, text="")
        return httpx.Response(404)

    source = YahooSource(profile_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    with pytest.raises(PriceUnavailable):
        await source.sectors(_etf())


async def test_the_crumb_and_the_symbol_never_reach_the_log(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    fake = FakeYahoo({"SCRT.DE": _fund({"technology": "1"})}, crumbs=("crumb-SECRET", "crumb-2"))
    source = _source(fake)
    assert await source.sectors(_etf("SCRT.DE")) == {"technology": Decimal(1)}
    fake.expire()
    await source.sectors(_etf("SCRT.DE"))
    # The capture works: a host that carries nothing of the household's still logs.
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200))) as c:
        await c.get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml")
    assert "www.ecb.europa.eu" in caplog.text
    for held in ("crumb-SECRET", "SCRT", "jar-value", "yahoo", "quoteSummary", "getcrumb"):
        assert held not in caplog.text


async def test_failures_say_no_url() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "fc.yahoo.com":
            raise httpx.ConnectError("refused")
        return httpx.Response(500)

    source = YahooSource(profile_client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    with pytest.raises(PriceUnavailable) as caught:
        await source.sectors(_etf("SCRT.DE"))
    assert "SCRT" not in str(caught.value) and "yahoo.com" not in str(caught.value)


# Exact weights


def test_exact_weights_keep_six_places_put_the_rest_on_the_largest_and_drop_nothing_real() -> None:
    assert exact_weights(_d({"energy": "2", "technology": "2"})) == _d(
        {"energy": "0.5", "technology": "0.5"}
    )
    found = exact_weights(_d({"energy": "0.1234567", "technology": "0.8765433"}))
    assert found == _d({"energy": "0.123457", "technology": "0.876543"})
    assert exact_weights(_d({"energy": "0", "technology": "1"})) == _d({"technology": "1"})
    assert exact_weights({}) is None
    assert exact_weights(_d({"energy": "0"})) is None
