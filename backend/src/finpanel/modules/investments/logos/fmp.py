"""Financial Modeling Prep's company logos: the only module that knows their URL.

`https://financialmodelingprep.com/image-stock/{SYMBOL}.png` answers with a small PNG for a
ticker in Yahoo's form (`AAPL`, `VWCE.DE`, `IWDA.AS`) and 404 for one it doesn't know. No key:
the endpoint is public and documented by FMP as a company's logo "to add visual interest to a
website". Stocks, ETFs and funds are asked by their Yahoo symbol (else their own); coins are
CoinGecko's.
"""

from __future__ import annotations

import re
from urllib.parse import quote

import httpx

from finpanel.modules.investments.logos.provider import (
    TIMEOUT_S,
    Image,
    LogoTarget,
    download,
)
from finpanel.modules.investments.quiet import quiet

HOST = "financialmodelingprep.com"
BASE = f"https://{HOST}/image-stock/"
# A logo URL carries the listing's symbol: never logged.
quiet(HOST)
# What a ticker is made of here; anything else is never sent.
_SYMBOL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.\-]{0,39}$")


class FmpLogos:
    name = "fmp"

    def __init__(self, *, client: httpx.AsyncClient | None = None) -> None:
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=TIMEOUT_S, follow_redirects=False)

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    async def logo(self, target: LogoTarget) -> Image | None:
        if target.kind == "crypto":
            return None
        symbol = (target.yahoo_symbol or target.symbol).strip().upper()
        if not _SYMBOL.match(symbol):
            return None
        return await download(
            self._client,
            BASE + quote(symbol, safe=".-") + ".png",
            hosts=frozenset({HOST}),
            source="FMP",
        )
