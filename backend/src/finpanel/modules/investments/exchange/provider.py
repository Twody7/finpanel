"""The port finpanel reads an exchange's balances through, and the plain data it exchanges.

Nothing here knows an exchange: `kraken.py` is the only file that knows Kraken's URLs,
signing and fields. Tests drive a fake (`fake_exchange` in tests/conftest.py), never the
network. Errors carry no key, no secret and no response body.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Protocol


@dataclass(frozen=True)
class ExchangeBalance:
    """One asset as the exchange names it (Kraken's `XXBT`, `DOT.S`, `ZEUR`), and how much of
    it the account holds."""

    asset: str
    units: Decimal


class ExchangeError(Exception):
    """Base for every failure an exchange reports."""


class ExchangeAuthError(ExchangeError):
    """The exchange refused the key: unknown, revoked, or the secret doesn't sign for it."""


class ExchangePermissionError(ExchangeError):
    """The key is valid but may not read balances (Kraken's "Query Funds" isn't ticked)."""


class ExchangeUnavailable(ExchangeError):  # noqa: N818
    """No answer, or one finpanel can't read."""


class ExchangeNonceRejected(ExchangeError):  # noqa: N818
    """The exchange refused the request's nonce (two requests on one key crossed): nothing is
    wrong with the key, and the next try passes."""


class ExchangeRateLimited(ExchangeError):  # noqa: N818
    """The exchange is limiting requests; `retry_at` is when it said to ask again, if it did."""

    def __init__(self, retry_at: datetime | None = None) -> None:
        super().__init__("The exchange is limiting requests")
        self.retry_at = retry_at


class ExchangeClient(Protocol):
    async def balances(self) -> list[ExchangeBalance]:
        """Every asset the account holds, in the exchange's own codes."""
        ...

    async def aclose(self) -> None: ...
