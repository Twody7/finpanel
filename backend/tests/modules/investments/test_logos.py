"""Listings' logos: the adapters' safety (MockTransport, never the network), what is kept and
when it is asked again, the setting that turns fetching off, and the route that serves them.

Every test lists `household` before `db`: the household fixture's TRUNCATE waits on the db
fixture's open transaction, so the other order deadlocks the teardown.
"""

from __future__ import annotations

import asyncio
import gzip
import json
import uuid
from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, update

from finpanel.modules.household.models import Household
from finpanel.modules.investments import instruments, jobs, valuation
from finpanel.modules.investments.logos import service as logos
from finpanel.modules.investments.logos.coingecko import CoinGeckoLogos
from finpanel.modules.investments.logos.fmp import FmpLogos
from finpanel.modules.investments.logos.provider import (
    MAX_BYTES,
    Image,
    LogoTarget,
    LogoUnavailable,
)
from finpanel.modules.investments.models import InstrumentLogo
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext
from tests.modules.investments.conftest import PNG, FakeLogos
from tests.modules.investments.conftest import listing as make_listing

BASE = "/api/v1/investments"
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 16
WEBP = b"RIFF\x10\x00\x00\x00WEBPVP8 " + b"\x00" * 8
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
STOCK = LogoTarget(kind="etf", symbol="VWCE", yahoo_symbol="vwce.de")
COIN = LogoTarget(kind="crypto", symbol="BTC", coingecko_id="bitcoin")
FMP_URL = "https://financialmodelingprep.com/image-stock/VWCE.DE.png"
COIN_IMAGE = "https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png?1696501400"


# The adapters


Handler = Callable[[httpx.Request], httpx.Response]


def _client(handler: Handler, seen: list[httpx.Request]) -> httpx.AsyncClient:
    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    return httpx.AsyncClient(transport=httpx.MockTransport(record))


def _image(content: bytes, content_type: str = "image/png", **headers: str) -> httpx.Response:
    # A stream, as an answer off the network is: read as it arrives.
    return httpx.Response(
        200, stream=httpx.ByteStream(content), headers={"Content-Type": content_type, **headers}
    )


async def _fmp(handler: Handler, target: LogoTarget = STOCK) -> tuple[Any, list[httpx.Request]]:
    seen: list[httpx.Request] = []
    async with _client(handler, seen) as client:
        return await FmpLogos(client=client).logo(target), seen


async def test_fmp_asks_by_the_yahoo_ticker_and_keeps_a_png() -> None:
    found, seen = await _fmp(lambda r: _image(PNG))
    assert found == Image(PNG, "image/png")
    assert [str(r.url) for r in seen] == [FMP_URL]
    assert seen[0].headers["Accept-Encoding"] == "identity"


@pytest.mark.parametrize(
    ("content", "content_type", "stored"),
    [(JPEG, "image/jpeg", "image/jpeg"), (WEBP, "image/webp", "image/webp")],
)
async def test_jpeg_and_webp_are_kept_by_their_bytes(
    content: bytes, content_type: str, stored: str
) -> None:
    found, _ = await _fmp(lambda r: _image(content, content_type))
    assert found == Image(content, stored)


@pytest.mark.parametrize(
    "response",
    [
        # SVG can carry script: never kept, however it is labelled.
        _image(SVG, "image/svg+xml"),
        _image(SVG, "image/png"),
        # The label must be an image finpanel keeps, and the bytes must prove it.
        _image(b"<html>not found</html>", "image/png"),
        _image(PNG, "text/html"),
        _image(b"GIF89a" + b"\x00" * 10, "image/gif"),
        _image(b"", "image/png"),
        # Too big, declared or not.
        _image(PNG + b"\x00" * MAX_BYTES, "image/png"),
        _image(PNG, "image/png", **{"Content-Length": str(MAX_BYTES + 1)}),
        # Compressed: nothing is unpacked.
        _image(gzip.compress(PNG), "image/png", **{"Content-Encoding": "gzip"}),
        httpx.Response(404, text="Not found"),
        httpx.Response(403, text="Forbidden"),
    ],
    ids=[
        "svg",
        "svg-labelled-png",
        "html-labelled-png",
        "png-labelled-html",
        "gif",
        "empty",
        "oversize",
        "oversize-declared",
        "gzip",
        "404",
        "403",
    ],
)
async def test_fmp_keeps_nothing_it_cannot_prove_is_a_small_image(
    response: httpx.Response,
) -> None:
    found, _ = await _fmp(lambda r: response)
    assert found is None


async def test_a_redirect_is_never_followed() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "financialmodelingprep.com":
            return httpx.Response(302, headers={"Location": "https://evil.example/logo.png"})
        return _image(PNG)

    found, seen = await _fmp(handler)
    assert found is None
    assert [r.url.host for r in seen] == ["financialmodelingprep.com"]


@pytest.mark.parametrize("status", [408, 429, 500, 503])
async def test_a_source_that_says_later_is_asked_again(status: int) -> None:
    with pytest.raises(LogoUnavailable) as raised:
        await _fmp(lambda r: httpx.Response(status))
    assert str(raised.value) == f"FMP answered {status}"


async def test_no_answer_is_asked_again_and_says_no_url() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("timed out", request=request)

    with pytest.raises(LogoUnavailable) as raised:
        await _fmp(handler)
    assert "http" not in str(raised.value)


class _Trickle(httpx.AsyncByteStream):
    """A byte at a time, each read inside httpx's per-read timeout, for as long as it likes."""

    def __init__(self, first: bytes) -> None:
        self.first = first

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield self.first
        for _ in range(10_000):
            await asyncio.sleep(0.01)
            yield b"\x00"


async def test_a_trickled_image_stops_at_the_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    """The 10 s timeout is per read: a 200 KB image sent a byte each 9 s lasts for days. The
    whole download has its own deadline (O-3)."""
    from finpanel.modules.investments.logos import provider

    monkeypatch.setattr(provider, "DEADLINE_S", 0.2)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=_Trickle(PNG), headers={"Content-Type": "image/png"})

    with pytest.raises(LogoUnavailable):
        await _fmp(handler)


async def test_trickled_coin_details_stop_at_the_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    from finpanel.modules.investments.logos import provider

    monkeypatch.setattr(provider, "DEADLINE_S", 0.2)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200, stream=_Trickle(b'{"id": "'), headers={"Content-Type": "application/json"}
        )

    with pytest.raises(LogoUnavailable):
        await _coin(handler)


@pytest.mark.parametrize(
    "target",
    [
        COIN,
        LogoTarget(kind="stock", symbol="../../admin"),
        LogoTarget(kind="stock", symbol="A B"),
        LogoTarget(kind="stock", symbol="X", yahoo_symbol="^GSPC"),
    ],
)
async def test_fmp_asks_nothing_for_a_coin_or_an_odd_ticker(target: LogoTarget) -> None:
    found, seen = await _fmp(lambda r: _image(PNG), target)
    assert found is None and seen == []


def _coingecko(image: dict[str, Any] | None) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "api.coingecko.com":
            assert request.url.path == "/api/v3/coins/bitcoin"
            assert request.url.params["market_data"] == "false"
            body = json.dumps({"id": "bitcoin", "image": image}).encode()
            return httpx.Response(200, stream=httpx.ByteStream(body))
        return _image(PNG)

    return handler


async def _coin(handler: Handler, key: str | None = None) -> tuple[Any, list[httpx.Request]]:
    seen: list[httpx.Request] = []
    async with _client(handler, seen) as client:
        return await CoinGeckoLogos(key, client=client).logo(COIN), seen


async def test_coingecko_keeps_the_coins_large_image() -> None:
    found, seen = await _coin(
        _coingecko({"thumb": "https://coin-images.coingecko.com/t.png", "large": COIN_IMAGE}),
        key="demo-key",
    )
    assert found == Image(PNG, "image/png")
    assert [str(r.url) for r in seen][1] == COIN_IMAGE
    # The demo key goes in the header to CoinGecko's API only, never to the image host.
    assert seen[0].headers["x-cg-demo-api-key"] == "demo-key"
    assert "x-cg-demo-api-key" not in seen[1].headers


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/bitcoin.png",
        "http://coin-images.coingecko.com/coins/images/1/large/bitcoin.png",
        "https://coin-images.coingecko.com:8443/bitcoin.png",
        "https://user:pw@coin-images.coingecko.com/bitcoin.png",
        "https://coin-images.coingecko.com.evil.example/bitcoin.png",
        "file:///etc/passwd",
    ],
)
async def test_coingecko_never_fetches_an_image_off_its_own_host(url: str) -> None:
    found, seen = await _coin(_coingecko({"large": url}))
    assert found is None
    assert [r.url.host for r in seen] == ["api.coingecko.com"]


async def test_coingecko_without_an_image_or_coin_has_none() -> None:
    found, _ = await _coin(_coingecko(None))
    assert found is None
    found, _ = await _coin(lambda r: httpx.Response(404, json={"error": "coin not found"}))
    assert found is None


def _details_stream(body: bytes, **headers: str) -> Handler:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "api.coingecko.com":
            # A stream, as an answer off the network is: never a body read at once.
            return httpx.Response(
                200,
                stream=httpx.ByteStream(body),
                headers={"Content-Type": "application/json", **headers},
            )
        return _image(PNG)

    return handler


async def test_coingecko_details_are_read_raw_and_capped() -> None:
    """A coin's details are counted as they arrive, like an image (M6): no compressed answer is
    unpacked, and nothing past the cap is read."""
    details = json.dumps({"id": "bitcoin", "image": {"large": COIN_IMAGE}}).encode()
    found, seen = await _coin(_details_stream(details))
    assert found == Image(PNG, "image/png")
    assert seen[0].headers["accept-encoding"] == "identity"
    found, seen = await _coin(
        _details_stream(gzip.compress(details), **{"Content-Encoding": "gzip"})
    )
    assert found is None and len(seen) == 1
    padded = details[:-1] + b',"pad":"' + b"x" * (1024 * 1024) + b'"}'
    found, seen = await _coin(_details_stream(padded))
    assert found is None and len(seen) == 1


async def test_coingecko_rate_limited_is_asked_again() -> None:
    with pytest.raises(LogoUnavailable):
        await _coin(lambda r: httpx.Response(429))


# What is kept, and when it is asked again


def _png(tag: bytes = b"") -> Image:
    return Image(PNG + tag, "image/png")


async def _add(app: FastAPI, household: Household, **over: Any) -> uuid.UUID:
    async with app.state.session_factory() as s:
        instrument = await instruments.get_or_create_instrument(
            s, household.id, make_listing(**over)
        )
        await s.commit()
        return instrument.id


async def _logo_row(app: FastAPI, instrument_id: uuid.UUID) -> InstrumentLogo | None:
    async with app.state.session_factory() as s:
        return (
            await s.execute(
                select(InstrumentLogo).where(InstrumentLogo.instrument_id == instrument_id)
            )
        ).scalar_one_or_none()


async def _fetch_missing(app: FastAPI, household: Household, fake: FakeLogos) -> logos.Fetched:
    async with app.state.session_factory() as s:
        return await logos.fetch_missing(s, fake.build(), household.id)


async def test_a_listing_with_no_logo_is_asked_again_only_after_30_days(
    app: FastAPI, household: Household, fake_logos: FakeLogos, monkeypatch: pytest.MonkeyPatch
) -> None:
    found = await _add(app, household, symbol="HAS", yahoo_symbol="HAS.DE")
    none = await _add(app, household, symbol="NON", yahoo_symbol="NON.DE")
    down = await _add(app, household, symbol="DWN", yahoo_symbol="DWN.DE")
    coin = await _add(
        app,
        household,
        kind="crypto",
        symbol="BTC",
        exchange="CoinGecko",
        yahoo_symbol=None,
        av_symbol=None,
        coingecko_id="bitcoin",
    )
    fake_logos.stocks.images = {"HAS": _png(), "NON": None, "DWN": LogoUnavailable("FMP 503")}
    fake_logos.coins.images = {"bitcoin": _png(b"coin")}
    start = datetime(2026, 10, 24, 12, tzinfo=UTC)
    monkeypatch.setattr(logos, "now", lambda: start)

    got = await _fetch_missing(app, household, fake_logos)
    assert (got.found, got.none, got.failed) == (2, 1, 1)
    kept = await _logo_row(app, found)
    assert kept is not None and kept.content == PNG and kept.content_type == "image/png"
    assert kept.retry_after is None and kept.etag == logos.etag_of(PNG)
    marked = await _logo_row(app, none)
    assert marked is not None and marked.content is None
    assert marked.retry_after == start + timedelta(days=30)
    # No answer keeps nothing: the next run asks again.
    assert await _logo_row(app, down) is None
    assert (await _logo_row(app, coin)) is not None

    # The next day: only the one that didn't answer is asked.
    fake_logos.stocks.asked.clear()
    fake_logos.coins.asked.clear()
    monkeypatch.setattr(logos, "now", lambda: start + timedelta(days=1))
    await _fetch_missing(app, household, fake_logos)
    assert [t.symbol for t in fake_logos.asked] == ["DWN"]

    # 30 days on, the one with none is asked again, and keeps what it then finds.
    fake_logos.stocks.asked.clear()
    fake_logos.stocks.images["NON"] = _png(b"late")
    monkeypatch.setattr(logos, "now", lambda: start + timedelta(days=30))
    await _fetch_missing(app, household, fake_logos)
    assert sorted(t.symbol for t in fake_logos.asked) == ["DWN", "NON"]
    late = await _logo_row(app, none)
    assert late is not None and late.content == PNG + b"late" and late.retry_after is None


async def test_logos_are_read_and_fetched_by_household(
    app: FastAPI, household: Household, fake_logos: FakeLogos
) -> None:
    """finpanel keeps one household, but every logo query names it: another id finds
    nothing to fetch and no logo to serve."""
    ours = await _add(app, household, symbol="OURS", yahoo_symbol="OURS.DE")
    fake_logos.stocks.images = {"OURS": _png()}
    elsewhere = uuid.uuid4()
    async with app.state.session_factory() as s:
        assert await logos.fetch_missing(s, fake_logos.build(), elsewhere) == logos.Fetched()
    assert fake_logos.asked == []
    await _fetch_missing(app, household, fake_logos)
    async with app.state.session_factory() as s:
        assert await logos.stored(s, elsewhere, ours) is None
        found = await logos.stored(s, household.id, ours)
    assert found is not None and found.content == PNG


# The daily run, and the setting


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def _set_fetching(app: FastAPI, on: bool) -> None:
    async with app.state.session_factory() as s:
        await SettingsService(s, app.state.data_keys).set(logos.ENABLED_KEY, on, None)
        await s.commit()


@pytest.fixture
def _today(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(valuation, "today", lambda: datetime(2026, 10, 23, tzinfo=UTC).date())


@pytest.mark.parametrize("on", [True, False])
async def test_the_daily_run_fetches_missing_logos_unless_turned_off(
    app: FastAPI,
    household: Household,
    fake_logos: FakeLogos,
    fake_pricing: Any,
    fake_ecb: Any,
    _today: None,
    on: bool,
) -> None:
    if not on:
        await _set_fetching(app, False)
    held = await _add(app, household, symbol="HLD", yahoo_symbol="HLD.DE")
    fake_logos.stocks.images = {"HLD": _png()}
    result = await jobs.snapshot(_ctx(app), {})
    assert result["status"] == "ok"
    assert [t.symbol for t in fake_logos.asked] == (["HLD"] if on else [])
    assert (await _logo_row(app, held) is not None) is on


async def test_a_logo_failure_never_fails_the_daily_run(
    app: FastAPI,
    household: Household,
    fake_logos: FakeLogos,
    fake_pricing: Any,
    fake_ecb: Any,
    _today: None,
) -> None:
    await _add(app, household, symbol="BAD", yahoo_symbol="BAD.DE")
    fake_logos.stocks.images = {"BAD": RuntimeError("a bug")}
    assert (await jobs.snapshot(_ctx(app), {}))["status"] == "ok"


def test_fetching_logos_is_an_admin_setting_on_by_default() -> None:
    from finpanel.core.registry import settings_registry

    desc = settings_registry.get(logos.ENABLED_KEY)
    assert (desc.type, desc.default, desc.internal) == ("boolean", True, False)
    assert desc.label_key == "settings.pricing.fetch_logos"


# Adding a listing, the overview, and the route


async def _csrf(client: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await client.get("/api/v1/auth/session")).json()["csrf_token"]}


def _body(**over: Any) -> dict[str, Any]:
    item = make_listing(**over)
    return {
        "kind": item.kind,
        "name": item.name,
        "symbol": item.symbol,
        "exchange": item.exchange,
        "currency": item.currency,
        "isin": item.isin,
        "yahoo_symbol": item.yahoo_symbol,
        "av_symbol": item.av_symbol,
        "coingecko_id": item.coingecko_id,
    }


async def _queued(app: FastAPI) -> list[dict[str, Any]]:
    async with app.state.session_factory() as s:
        runs = await s.execute(
            select(JobRun).where(JobRun.job_name == logos.JOB_NAME).order_by(JobRun.created_at)
        )
        return [r.payload for r in runs.scalars() if r.status == "queued"]


async def test_adding_a_listing_queues_its_logo_and_never_asks_a_source_itself(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    fake_logos: FakeLogos,
    fake_pricing: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Ruling 43: a slow CoinGecko never holds up saving a trade. The request only queues the
    fetch; the worker asks the source."""
    built: list[SettingsService] = []

    async def inline(settings: SettingsService) -> Any:
        built.append(settings)
        raise AssertionError("a logo source built inside the request")

    monkeypatch.setattr(logos, "FACTORY", inline)
    fake_logos.stocks.images = {"ABC": _png()}
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=await _csrf(logged_in))
    assert r.status_code == 200, r.text
    added = r.json()
    assert added["has_logo"] is False
    assert built == [] and fake_logos.asked == []
    assert await _queued(app) == [{"instrument_id": added["id"]}]
    # Picked again before the worker ran: one fetch is waiting already.
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=await _csrf(logged_in))
    assert await _queued(app) == [{"instrument_id": added["id"]}]

    monkeypatch.setattr(logos, "FACTORY", lambda settings: _built(fake_logos))
    result = await jobs.fetch_logos(_ctx(app), {"instrument_id": added["id"]})
    assert result == {"status": "ok", "found": 1, "none": 0, "failed": 0}
    assert [t.yahoo_symbol for t in fake_logos.asked] == ["ABC.DE"]

    r = await logged_in.get(f"{BASE}/instruments/{added['id']}/logo")
    assert r.status_code == 200
    assert r.content == PNG
    assert r.headers["content-type"] == "image/png"
    assert r.headers["cache-control"] == "private, max-age=86400"
    assert r.headers["x-content-type-options"] == "nosniff"
    etag = r.headers["etag"]
    assert etag == f'"{logos.etag_of(PNG)}"'

    again = await logged_in.get(
        f"{BASE}/instruments/{added['id']}/logo", headers={"If-None-Match": etag}
    )
    assert (again.status_code, again.content) == (304, b"")
    assert again.headers["etag"] == etag

    # Adding it again queues nothing: the logo is kept.
    await _settle(app)
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=await _csrf(logged_in))
    assert r.json()["has_logo"] is True and await _queued(app) == []

    overview = (await logged_in.get(f"{BASE}/overview")).json()
    assert overview["groups"] == []  # picked, never bought: no line to show it on


async def _built(fake: FakeLogos) -> Any:
    return fake.build()


async def _settle(app: FastAPI) -> None:
    """Mark every queued run done, as the worker would once it ran them."""
    async with app.state.session_factory() as s:
        await s.execute(update(JobRun).values(status="success"))
        await s.commit()


async def test_every_other_api_answer_stays_uncached(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get(f"{BASE}/overview")
    assert r.headers["cache-control"] == "no-store"


async def test_a_listing_with_no_logo_answers_404(
    logged_in: httpx.AsyncClient, household: Household, fake_logos: FakeLogos, fake_pricing: Any
) -> None:
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=await _csrf(logged_in))
    assert r.json()["has_logo"] is False
    r = await logged_in.get(f"{BASE}/instruments/{r.json()['id']}/logo")
    assert r.status_code == 404
    r = await logged_in.get(f"{BASE}/instruments/{uuid.uuid4()}/logo")
    assert r.status_code == 404


async def test_a_source_with_no_answer_leaves_the_queued_fetch_to_the_daily_run(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    fake_logos: FakeLogos,
    fake_pricing: Any,
) -> None:
    fake_logos.stocks.images = {"ABC": LogoUnavailable("FMP 503")}
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=await _csrf(logged_in))
    assert r.status_code == 200, r.text
    result = await jobs.fetch_logos(_ctx(app), {"instrument_id": r.json()["id"]})
    assert result == {"status": "ok", "found": 0, "none": 0, "failed": 1}
    # Nothing kept: the next daily run asks again.
    assert await _logo_row(app, uuid.UUID(r.json()["id"])) is None


async def test_with_fetching_off_nothing_is_queued_or_asked_and_kept_logos_are_still_served(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    household: Household,
    fake_logos: FakeLogos,
    fake_pricing: Any,
) -> None:
    kept = await _add(app, household, symbol="OLD", yahoo_symbol="OLD.DE")
    async with app.state.session_factory() as s:
        s.add(
            InstrumentLogo(
                instrument_id=kept,
                content=PNG,
                content_type="image/png",
                etag=logos.etag_of(PNG),
                fetched_at=datetime.now(UTC),
            )
        )
        await s.commit()
    h = await _csrf(logged_in)
    fake_logos.stocks.images = {"ABC": _png()}
    r = await logged_in.post(f"{BASE}/instruments", json=_body(), headers=h)
    queued = await _queued(app)
    assert queued == [{"instrument_id": r.json()["id"]}]

    r = await logged_in.put(
        "/api/v1/settings/investments.fetch_logos", json={"value": False}, headers=h
    )
    assert r.status_code == 200, r.text
    # Turned off after the fetch was queued: the run asks nothing either.
    assert await jobs.fetch_logos(_ctx(app), queued[0]) == {"status": "ok", "off": True}
    await _settle(app)
    r = await logged_in.post(
        f"{BASE}/instruments", json=_body(symbol="NEW", yahoo_symbol="NEW.DE"), headers=h
    )
    assert r.status_code == 200 and r.json()["has_logo"] is False
    assert await _queued(app) == [] and fake_logos.asked == []
    assert (await logged_in.get(f"{BASE}/instruments/{kept}/logo")).content == PNG


async def test_run_now_fetches_every_listing_still_without_a_logo(
    app: FastAPI, household: Household, fake_logos: FakeLogos
) -> None:
    first = await _add(app, household, symbol="ONE", yahoo_symbol="ONE.DE")
    second = await _add(app, household, symbol="TWO", yahoo_symbol="TWO.DE")
    fake_logos.stocks.images = {"ONE": _png(), "TWO": _png(b"2")}
    assert (await jobs.fetch_logos(_ctx(app), {}))["found"] == 2
    assert await _logo_row(app, first) is not None and await _logo_row(app, second) is not None


async def test_a_queued_fetch_for_something_that_is_not_an_id_fails_its_run(
    app: FastAPI, household: Household
) -> None:
    # Only finpanel queues these: a bad one is a bug, and the run shows failed.
    with pytest.raises(ValueError, match="not an id"):
        await jobs.fetch_logos(_ctx(app), {"instrument_id": "not-an-id"})


async def test_the_overview_says_which_lines_have_a_logo(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    from datetime import date
    from decimal import Decimal

    from finpanel.modules.banking import service as banking
    from finpanel.modules.investments.models import Holding, LedgerEntry

    async with app.state.session_factory() as s:
        broker = await banking.create_manual_account(
            s,
            household_id=household.id,
            actor_id=uuid.uuid4(),
            display_name="Test broker",
            manual_kind="broker_cash",
            currency="EUR",
            amount=Decimal("0"),
        )
        ids = {}
        for symbol in ("LOG", "NOL"):
            instrument = await instruments.get_or_create_instrument(
                s, household.id, make_listing(symbol=symbol, yahoo_symbol=f"{symbol}.DE")
            )
            holding = Holding(account_id=broker.id, instrument_id=instrument.id, source="manual")
            s.add(holding)
            await s.flush()
            s.add(
                LedgerEntry(
                    holding_id=holding.id,
                    day=date(2026, 10, 1),
                    type="buy",
                    units=Decimal("1"),
                    source="manual",
                )
            )
            ids[symbol] = instrument.id
        s.add(
            InstrumentLogo(
                instrument_id=ids["LOG"],
                content=PNG,
                content_type="image/png",
                etag=logos.etag_of(PNG),
                fetched_at=datetime.now(UTC),
            )
        )
        await s.commit()
    body = (await logged_in.get(f"{BASE}/overview")).json()
    found = {
        line["instrument"]["symbol"]: line["instrument"]["has_logo"]
        for group in body["groups"]
        for line in group["lines"]
    }
    assert found == {"LOG": True, "NOL": False}


async def test_a_logo_fetch_queued_while_the_host_slept_runs_once_the_worker_is_up(
    app: FastAPI, household: Household, fake_logos: FakeLogos
) -> None:
    """It has no slot to miss: a queued run waits as queued, however long the host slept,
    and the first poll after the wake runs it."""
    from finpanel.core.registry import job_registry
    from finpanel.worker.runner import build_scheduler, enqueue_due, poll_queued

    held = await _add(app, household, symbol="WAK", yahoo_symbol="WAK.DE")
    fake_logos.stocks.images = {"WAK": _png()}
    async with app.state.session_factory() as s:
        s.add(
            JobRun(
                job_name=logos.JOB_NAME,
                payload={"instrument_id": str(held)},
                created_at=datetime.now(UTC) - timedelta(hours=8),
            )
        )
        await s.commit()
    jobs.register()
    ctx = _ctx(app)  # the worker, back up after the sleep
    assert build_scheduler(ctx, job_registry).get_job(logos.JOB_NAME) is None
    assert logos.JOB_NAME not in await enqueue_due(ctx, registry=job_registry)
    assert await poll_queued(ctx, job_registry) >= 1
    assert await _logo_row(app, held) is not None
    assert await _queued(app) == []
