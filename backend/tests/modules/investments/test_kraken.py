"""Kraken's adapter against httpx.MockTransport: its one request (BalanceEx), its signature,
its errors and its asset codes. Bodies follow Kraken's documented response shape; every key,
secret and balance here is invented. Nothing reaches the network."""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest

from finpanel.modules.investments.exchange import kraken
from finpanel.modules.investments.exchange.kraken import KrakenClient, base_asset, sign
from finpanel.modules.investments.exchange.provider import (
    ExchangeAuthError,
    ExchangeBalance,
    ExchangeNonceRejected,
    ExchangePermissionError,
    ExchangeRateLimited,
    ExchangeUnavailable,
)

Handler = Callable[[httpx.Request], httpx.Response]

# Invented: a key and a 64-byte secret, base64 as Kraken hands them out.
KEY = "TESTKEY0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789abcdefghij"
SECRET = base64.b64encode(bytes(range(64))).decode()


def _client(handler: Handler, *, key: str = KEY, secret: str = SECRET) -> KrakenClient:
    return KrakenClient(key, secret, transport=httpx.MockTransport(handler))


def _ok(result: dict[str, Any]) -> httpx.Response:
    return httpx.Response(200, json={"error": [], "result": result})


def _refused(*errors: str) -> httpx.Response:
    return httpx.Response(200, json={"error": list(errors)})


# Signing


def test_the_signature_matches_krakens_documented_example() -> None:
    """Kraken's REST docs ("Authentication") publish this example: its private key, nonce,
    encoded payload and URI path, and the API-Sign they give. The key is Kraken's published
    sample, not a credential. The expected value was also recomputed offline from the
    documented algorithm (base64(HMAC-SHA512(base64decode(secret), path + SHA256(nonce +
    postdata)))) and agrees."""
    secret = (
        "kQH5HW/8p1uGOVjbgWA7FunAmGO8lsSUXNsu3eow76sz84Q18fWxnyRzBHCd3pd5nE9qa99HAZtuZuj6F1huXg=="
    )
    nonce = "1616492376594"
    postdata = "nonce=1616492376594&ordertype=limit&pair=XBTUSD&price=37500&type=buy&volume=1.25"
    expected = (
        "4/dpxb3iT4tp/ZCVEwSnEsLxx0bqyhLpdfOpc6fn7OR8+UClSV5n9E6aSS8MPtnRfp32bAb0nmbRn6H8ndwLUQ=="
    )
    assert sign("/0/private/AddOrder", nonce, postdata, secret) == expected


def test_nonces_strictly_increase_within_the_process() -> None:
    nonces = [kraken.next_nonce() for _ in range(50)]
    assert all(b > a for a, b in zip(nonces, nonces[1:], strict=False))
    # Milliseconds since the epoch.
    assert abs(nonces[0] - datetime.now(UTC).timestamp() * 1000) < 60_000


# The one request


async def test_balances_is_one_signed_post_to_balance_ex_and_reads_the_balance() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _ok(
            {
                "ZEUR": {"balance": "1250.5000", "hold_trade": "100.0000"},
                "XXBT": {"balance": "0.0123456789", "hold_trade": "0.0100000000"},
                "DOT.S": {"balance": "12.5000000000"},
            }
        )

    async with _client(handler) as client:
        got = await client.balances()

    # Units are the balance: units held in an open order are still owned.
    assert got == [
        ExchangeBalance("ZEUR", Decimal("1250.5000")),
        ExchangeBalance("XXBT", Decimal("0.0123456789")),
        ExchangeBalance("DOT.S", Decimal("12.5000000000")),
    ]
    (request,) = seen
    assert request.method == "POST"
    assert str(request.url) == "https://api.kraken.com/0/private/BalanceEx"
    assert request.headers["API-Key"] == KEY
    body = request.content.decode()
    nonce = parse_qs(body)["nonce"][0]
    assert body == f"nonce={nonce}"
    # The signature is the documented one for this very body.
    message = b"/0/private/BalanceEx" + hashlib.sha256((nonce + body).encode()).digest()
    expected = base64.b64encode(
        hmac.new(base64.b64decode(SECRET), message, hashlib.sha512).digest()
    ).decode()
    assert request.headers["API-Sign"] == expected


def test_only_balance_ex_exists_in_the_adapter() -> None:
    """No code path reaches Kraken's trading or funding endpoints: the adapter names one
    private path and nothing else."""
    source = open(kraken.__file__, encoding="utf-8").read()
    paths = {line.split('"')[1] for line in source.splitlines() if '"/0/' in line and "=" in line}
    assert paths == {"/0/private/BalanceEx"}
    for word in ("AddOrder", "Withdraw", "CancelOrder", "DepositAddresses", "Stake"):
        assert word not in source


async def test_a_refused_key_is_an_auth_error() -> None:
    for error in ("EAPI:Invalid key", "EAPI:Invalid signature"):
        async with _client(lambda request, e=error: _refused(e)) as client:
            with pytest.raises(ExchangeAuthError):
                await client.balances()


async def test_a_secret_that_isnt_base64_is_an_auth_error_and_asks_nothing() -> None:
    asked: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return _ok({})

    async with _client(handler, secret="not base64 at all!") as client:
        with pytest.raises(ExchangeAuthError):
            await client.balances()
    assert asked == []


async def test_a_key_without_query_funds_is_a_permission_error() -> None:
    async with _client(lambda request: _refused("EGeneral:Permission denied")) as client:
        with pytest.raises(ExchangePermissionError):
            await client.balances()


async def test_rate_limits_say_when_kraken_does() -> None:
    async with _client(lambda request: _refused("EAPI:Rate limit exceeded")) as client:
        with pytest.raises(ExchangeRateLimited) as caught:
            await client.balances()
    assert caught.value.retry_at is None

    async with _client(lambda request: _refused("EService:Throttled: 1793361600")) as client:
        with pytest.raises(ExchangeRateLimited) as throttled:
            await client.balances()
    assert throttled.value.retry_at == datetime.fromtimestamp(1793361600, UTC)

    # A time no clock reaches (or 5,000 digits, past int()'s limit) says nothing.
    for stamp in ("9" * 5000, "999999999999999"):
        async with _client(lambda request, s=stamp: _refused(f"EService:Throttled: {s}")) as c:
            with pytest.raises(ExchangeRateLimited) as far:
                await c.balances()
        assert far.value.retry_at is None

    async with _client(lambda request: httpx.Response(429)) as client:
        with pytest.raises(ExchangeRateLimited):
            await client.balances()


async def test_no_answer_or_a_bad_one_is_unavailable() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(f"cannot reach {request.url}")

    for handler in (
        down,
        lambda request: httpx.Response(502),
        lambda request: httpx.Response(200, content=b"<html>"),
        lambda request: _refused("EService:Unavailable"),
        lambda request: _refused("EGeneral:Internal error"),
    ):
        async with _client(handler) as client:
            with pytest.raises(ExchangeUnavailable) as caught:
                await client.balances()
        assert KEY not in str(caught.value) and SECRET not in str(caught.value)


async def test_the_key_and_kraken_never_reach_the_log(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    async with _client(lambda request: _ok({"XXBT": {"balance": "1.0"}})) as client:
        await client.balances()
    # The capture works: a host that carries nothing of the household's still logs.
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200))
    ) as other:
        await other.get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml")
    assert "www.ecb.europa.eu" in caplog.text
    assert "kraken" not in caplog.text.lower()
    assert KEY not in caplog.text and SECRET not in caplog.text


def test_the_client_never_shows_its_key_or_secret() -> None:
    client = KrakenClient(KEY, SECRET)
    assert KEY not in repr(client) and SECRET not in repr(client)


# Asset codes


@pytest.mark.parametrize(
    ("code", "expected"),
    [
        ("XXBT", ("BTC", False)),
        ("XBT", ("BTC", False)),
        ("XBT.M", ("BTC", False)),
        ("XETH", ("ETH", False)),
        ("ETH2", ("ETH", False)),
        ("ETH2.S", ("ETH", False)),
        ("ETH.F", ("ETH", False)),
        ("XXDG", ("DOGE", False)),
        ("XDG", ("DOGE", False)),
        ("DOT.S", ("DOT", False)),
        ("SOL.B", ("SOL", False)),
        ("ADA.P", ("ADA", False)),
        ("XLTC", ("LTC", False)),
        ("XXRP", ("XRP", False)),
        ("USDC", ("USDC", False)),
        ("ZEUR", ("EUR", True)),
        ("ZUSD", ("USD", True)),
        ("ZGBP", ("GBP", True)),
        ("ZCAD", ("CAD", True)),
        ("ZJPY", ("JPY", True)),
        ("CHF", ("CHF", True)),
        ("AUD", ("AUD", True)),
        ("EUR.M", ("EUR", True)),
        ("EUR.HOLD", ("EUR", True)),
        ("ZRX", ("ZRX", False)),
    ],
)
def test_kraken_codes_map_to_base_assets(code: str, expected: tuple[str, bool]) -> None:
    assert base_asset(code) == expected


async def test_a_crossed_nonce_is_its_own_error_not_kraken_being_down() -> None:
    """Two signed requests on one key crossing: nothing is wrong, the next try passes."""
    async with _client(lambda request: _refused("EAPI:Invalid nonce")) as client:
        with pytest.raises(ExchangeNonceRejected):
            await client.balances()


async def test_an_answer_too_large_once_decoded_is_unavailable() -> None:
    import gzip

    def bomb(_request: httpx.Request) -> httpx.Response:
        payload = b'{"error": [], "result": {"pad": "' + b"0" * 60_000_000 + b'"}}'
        return httpx.Response(
            200, content=gzip.compress(payload), headers={"Content-Encoding": "gzip"}
        )

    async with _client(bomb) as client:
        with pytest.raises(ExchangeUnavailable):
            await client.balances()
