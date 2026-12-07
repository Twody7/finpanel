"""Kraken: the only module that knows its URL, its signing and its fields.

Read-only, by construction: the one request here is `POST /0/private/BalanceEx`, which a key
with only "Query Funds" ticked may make. There is no code path to Kraken's trading, funding or
earn endpoints.

Each private request is signed (Kraken's REST docs, "Authentication"): `API-Sign` is
base64(HMAC-SHA512(base64decode(secret), uri_path + SHA256(nonce + postdata))), and `API-Key`
carries the key. The nonce is milliseconds since the epoch, strictly increasing in the
process. The key and the secret go in headers only, never in a URL, a log line or an error;
the request line to Kraken's host is dropped from httpx's logs anyway (`investments.quiet`).

A holding's units are its `balance`: units held in an open order (`hold_trade`) are still
owned.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import threading
import time
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any
from urllib.parse import urlencode

import httpx

from finpanel.core.http import request
from finpanel.modules.investments.exchange.provider import (
    ExchangeAuthError,
    ExchangeBalance,
    ExchangeNonceRejected,
    ExchangePermissionError,
    ExchangeRateLimited,
    ExchangeUnavailable,
)
from finpanel.modules.investments.pricing._common import body, decimal
from finpanel.modules.investments.quiet import quiet

# Kraken's balance answer, decoded, and the whole call: a few KB, a few seconds.
MAX_BODY_BYTES = 1_000_000
DEADLINE_S = 30.0
HOST = "api.kraken.com"
BASE = f"https://{HOST}"
BALANCE_PATH = "/0/private/BalanceEx"
# Its request line names nothing secret, but which exchange the household uses is its own.
quiet(HOST)
TIMEOUT_S = 15.0

# Kraken's error codes (its "errors" list), as finpanel reads them.
_AUTH = frozenset({"EAPI:Invalid key", "EAPI:Invalid signature"})
_PERMISSION = frozenset({"EGeneral:Permission denied"})
_RATE = frozenset({"EAPI:Rate limit exceeded", "EGeneral:Too many requests"})
_THROTTLED = "EService:Throttled"
_NONCE = frozenset({"EAPI:Invalid nonce"})

# Fiat Kraken holds as cash. Anything else is a coin (or an unknown asset).
FIAT = frozenset({"EUR", "USD", "GBP", "CAD", "JPY", "CHF", "AUD"})
# Staking, opt-in rewards, flexible, bonded and parachain variants, and funds on hold, all of
# the same asset.
_SUFFIXES = (".S", ".M", ".F", ".B", ".P", ".HOLD")
_ALIASES = {"XXBT": "BTC", "XBT": "BTC", "XXDG": "DOGE", "XDG": "DOGE"}


def base_asset(code: str) -> tuple[str, bool]:
    """The asset behind a Kraken code, and whether it is fiat: `XXBT`, `XBT.M` → BTC; `ETH2.S`
    → ETH; `XETH` → ETH; `ZEUR`, `EUR.HOLD` → EUR (fiat). A code it doesn't know stays as it
    is (upper case, its suffix gone)."""
    symbol = code.strip().upper()
    for suffix in _SUFFIXES:
        if symbol.endswith(suffix) and len(symbol) > len(suffix):
            symbol = symbol[: -len(suffix)]
            break
    if symbol == "ETH2":
        symbol = "ETH"
    if symbol in _ALIASES:
        return _ALIASES[symbol], False
    if len(symbol) == 4 and symbol[0] == "Z" and symbol[1:] in FIAT:
        symbol = symbol[1:]
    elif len(symbol) == 4 and symbol[0] == "X":
        symbol = symbol[1:]
    symbol = _ALIASES.get(symbol, symbol)
    return symbol, symbol in FIAT


_nonce_lock = threading.Lock()
_last_nonce = 0


def next_nonce() -> int:
    """Milliseconds since the epoch, strictly above the last one this process used."""
    global _last_nonce
    with _nonce_lock:
        _last_nonce = max(int(time.time() * 1000), _last_nonce + 1)
        return _last_nonce


def sign(uri_path: str, nonce: str, postdata: str, secret: str) -> str:
    """Kraken's `API-Sign` for a request. A secret that isn't base64 is refused as Kraken
    would refuse it (`ExchangeAuthError`), and named nowhere."""
    try:
        key = base64.b64decode(secret, validate=True)
    except (binascii.Error, ValueError):
        raise ExchangeAuthError("The secret isn't one Kraken issues") from None
    message = uri_path.encode() + hashlib.sha256((nonce + postdata).encode()).digest()
    return base64.b64encode(hmac.new(key, message, hashlib.sha512).digest()).decode()


def _retry_at(errors: list[str]) -> datetime | None:
    """`EService:Throttled: <unix time>` says when to ask again."""
    for error in errors:
        if error.startswith(_THROTTLED):
            stamp = error[len(_THROTTLED) :].lstrip(": ").strip()
            # A Unix time has at most 11 digits until the year 5138; a longer one is none.
            if stamp.isascii() and stamp.isdigit() and len(stamp) <= 11:
                return datetime.fromtimestamp(int(stamp), UTC)
    return None


def _raise_for(errors: list[str]) -> None:
    if any(e in _AUTH for e in errors):
        raise ExchangeAuthError("Kraken refused the key")
    if any(e in _PERMISSION for e in errors):
        raise ExchangePermissionError("The key may not query funds")
    if any(e in _NONCE for e in errors):
        raise ExchangeNonceRejected("Kraken refused the request's nonce")
    if any(e in _RATE or e.startswith(_THROTTLED) for e in errors):
        raise ExchangeRateLimited(_retry_at(errors))
    # Kraken's codes name no account data, but none is kept: a code it adds later is still
    # just "no usable answer".
    raise ExchangeUnavailable("Kraken refused the request")


class KrakenClient:
    def __init__(self, key: str, secret: str, transport: httpx.AsyncBaseTransport | None = None):
        self._key = key
        self._secret = secret
        self._client = httpx.AsyncClient(transport=transport, timeout=TIMEOUT_S)

    def __repr__(self) -> str:
        return "KrakenClient()"

    async def __aenter__(self) -> KrakenClient:
        return self

    async def __aexit__(self, *exc: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _private(self, path: str) -> Any:
        nonce = str(next_nonce())
        postdata = urlencode({"nonce": nonce})
        signature = sign(path, nonce, postdata, self._secret)
        try:
            headers = httpx.Headers(
                {
                    "API-Key": self._key,
                    "API-Sign": signature,
                    "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
                    "Accept": "application/json",
                }
            )
        except (UnicodeEncodeError, ValueError):
            # A key with characters no header can carry is no key Kraken issued.
            raise ExchangeAuthError("The key isn't one Kraken issues") from None
        try:
            response = await request(
                self._client,
                "POST",
                BASE + path,
                max_bytes=MAX_BODY_BYTES,
                deadline=DEADLINE_S,
                content=postdata,
                headers=headers,
            )
        except httpx.HTTPError:
            raise ExchangeUnavailable("Kraken did not answer") from None
        if response.status_code == 429:
            raise ExchangeRateLimited()
        if response.status_code != 200:
            raise ExchangeUnavailable(f"Kraken answered {response.status_code}")
        try:
            payload = body(response)
        except ValueError:
            raise ExchangeUnavailable("Kraken sent an answer finpanel can't read") from None
        if not isinstance(payload, dict):
            raise ExchangeUnavailable("Kraken sent an answer finpanel can't read")
        errors = [e for e in payload.get("error") or [] if isinstance(e, str)]
        if errors:
            _raise_for(errors)
        result = payload.get("result")
        if not isinstance(result, dict):
            raise ExchangeUnavailable("Kraken sent an answer finpanel can't read")
        return result

    async def balances(self) -> list[ExchangeBalance]:
        result = await self._private(BALANCE_PATH)
        out: list[ExchangeBalance] = []
        for code, entry in result.items():
            raw = entry.get("balance") if isinstance(entry, dict) else entry
            units = decimal(raw)
            if not isinstance(code, str) or not code.strip() or units is None:
                continue
            out.append(ExchangeBalance(code, Decimal(units)))
        return out
