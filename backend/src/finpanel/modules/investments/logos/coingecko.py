"""CoinGecko's coin images: the only module that knows where they are.

A coin's details (`/coins/{id}`, everything but its image left out) name its image on
CoinGecko's image host; the image is then downloaded from that host only. The household's demo
key, when saved, goes in its header as for prices (`pricing/coingecko.py`).
"""

from __future__ import annotations

import asyncio
import json
from typing import Any
from urllib.parse import quote

import httpx

from finpanel.modules.investments.logos import provider
from finpanel.modules.investments.logos.provider import (
    TIMEOUT_S,
    Image,
    LogoTarget,
    LogoUnavailable,
    download,
    transient,
)
from finpanel.modules.investments.pricing.coingecko import BASE, KEY_HEADER
from finpanel.modules.investments.quiet import quiet

# Where CoinGecko keeps coin images; an image named anywhere else is never fetched.
IMAGE_HOSTS = frozenset({"coin-images.coingecko.com", "assets.coingecko.com"})
# An image URL names the coin: never logged.
quiet(*IMAGE_HOSTS)
# A coin's details carry more than its image: these leave the rest out.
_ONLY_IMAGE = {
    "localization": "false",
    "tickers": "false",
    "market_data": "false",
    "community_data": "false",
    "developer_data": "false",
    "sparkline": "false",
}
# Largest first: `large` is 200 px or so, `small` 50.
_SIZES = ("large", "small", "thumb")
# A coin's details are small; more than this is no answer finpanel reads.
_MAX_DETAILS = 1024 * 1024


class CoinGeckoLogos:
    name = "coingecko"

    def __init__(self, api_key: str | None, *, client: httpx.AsyncClient | None = None) -> None:
        self.api_key = api_key or None
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S, follow_redirects=False)

    def __repr__(self) -> str:
        return f"CoinGeckoLogos(keyed={self.api_key is not None})"

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def _details(self, coin_id: str) -> Any:
        """The coin's details, read as `download` reads an image: raw bytes counted as they
        arrive, no compression unpacked, nothing past `_MAX_DETAILS`. None when there are none
        finpanel reads."""
        headers = {"Accept": "application/json", "Accept-Encoding": "identity"}
        if self.api_key:
            headers[KEY_HEADER] = self.api_key
        body = bytearray()
        try:
            async with (
                asyncio.timeout(provider.DEADLINE_S),
                self._client.stream(
                    "GET",
                    f"{BASE}/coins/{quote(coin_id, safe='')}",
                    params=_ONLY_IMAGE,
                    headers=headers,
                    timeout=TIMEOUT_S,
                    follow_redirects=False,
                ) as response,
            ):
                if transient(response.status_code):
                    raise LogoUnavailable(f"CoinGecko answered {response.status_code}")
                if response.status_code != 200:
                    return None
                if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                    return None
                async for chunk in response.aiter_raw():
                    body += chunk
                    if len(body) > _MAX_DETAILS:
                        return None
        except (httpx.HTTPError, TimeoutError):
            raise LogoUnavailable("CoinGecko did not answer") from None
        try:
            return json.loads(bytes(body))
        except ValueError:
            return None

    async def logo(self, target: LogoTarget) -> Image | None:
        if target.kind != "crypto" or not target.coingecko_id:
            return None
        details = await self._details(target.coingecko_id)
        image = details.get("image") if isinstance(details, dict) else None
        if not isinstance(image, dict):
            return None
        url = next((u for size in _SIZES if isinstance(u := image.get(size), str) and u), None)
        if url is None:
            return None
        return await download(self._client, url, hosts=IMAGE_HOSTS, source="CoinGecko")
