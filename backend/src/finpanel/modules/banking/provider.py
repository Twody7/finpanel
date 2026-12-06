"""The port finpanel talks to for bank data, and the plain data it exchanges.

Nothing here knows Enable Banking exists. `enablebanking.py` is the only module allowed to
know the provider's field names, URLs and units; everything downstream sees these dataclasses.
Tests drive `FakeBankProvider`, never the network.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any, Protocol


class ProviderError(Exception):
    """Base for every failure the adapter reports to the service layer."""


class ProviderAuthError(ProviderError):
    """Our own credentials are wrong: no key stored, bad application id, rejected signature.

    The operator fixes this on the Integrations card, not by reconnecting a bank.
    """


class ProviderConsentError(ProviderError):
    """The consent is gone: expired, revoked at the bank, or the session is no longer valid.

    The user fixes this by reconnecting that one bank.
    """


class ProviderRedirectNotAllowed(ProviderError):  # noqa: N818
    """The provider refuses the callback address this instance sends.

    The operator fixes this by adding that exact address to the application's allowed
    redirect URLs at the provider. Nothing is wrong with the bank or the credentials.
    """


class ProviderMisconfigured(ProviderError):  # noqa: N818
    """The provider understood the request and refused it, giving an error code.

    A configuration or request problem the operator can act on, not an outage. `code` is
    the provider's error code only; nothing else from its answer is kept.
    """

    def __init__(self, code: str) -> None:
        super().__init__(f"Enable Banking answered {code}")
        self.code = code


class ProviderRateLimited(ProviderError):  # noqa: N818
    def __init__(self, retry_after: int = 60) -> None:
        super().__init__("Rate limited by the provider")
        self.retry_after = retry_after


class ProviderUnavailable(ProviderError):  # noqa: N818
    """The provider or the bank is down, or answered with something unusable."""


@dataclass(frozen=True)
class ProviderBank:
    name: str
    country: str
    bic: str | None
    # No logo: its URL is a third party's image, which the browser would fetch from Enable
    # Banking's CDN (finpanel's CSP blocks it). A bank is shown by its initial.
    psu_types: tuple[str, ...]
    beta: bool
    # DAYS. The provider reports seconds; the adapter converts at its boundary so nothing
    # downstream has to remember which unit this is.
    max_consent_days: int


@dataclass(frozen=True)
class AuthorizationRequest:
    aspsp_name: str
    aspsp_country: str
    psu_type: str
    valid_until: datetime
    state: str
    redirect_url: str


@dataclass(frozen=True)
class AuthorizationStart:
    url: str


@dataclass(frozen=True)
class ProviderAccount:
    uid: str
    identification_hash: str
    iban: str | None
    name: str | None
    product: str | None
    currency: str


@dataclass(frozen=True)
class ProviderSession:
    session_id: str
    accounts: tuple[ProviderAccount, ...]
    valid_until: datetime | None


@dataclass(frozen=True)
class ProviderBalance:
    amount: Decimal
    currency: str
    balance_type: str
    reference_date: date | None


@dataclass(frozen=True)
class ProviderTransaction:
    amount: Decimal  # signed: negative is money out, so sums need no special casing
    currency: str
    booked: bool
    booking_date: date | None
    value_date: date | None
    transaction_date: date | None
    entry_reference: str | None
    provider_transaction_id: str | None
    counterparty_name: str | None
    remittance_information: str | None
    merchant_category_code: str | None
    bank_transaction_code: str | None
    raw: dict[str, Any]
    # The other side's IBAN when the bank sends one; matched by the monthly plan.
    counterparty_iban: str | None = None

    @property
    def effective_date(self) -> date | None:
        """The one date the rest of the system sorts, filters and dedupes on.

        Pending entries usually have no booking date, so preferring booking and falling back
        through value and transaction date is what keeps them from being mis-sorted or
        filtered away. All three are absent often enough to be worth reporting honestly; the
        sync layer substitutes the run date rather than have this property invent one.
        """
        return self.booking_date or self.value_date or self.transaction_date


@dataclass(frozen=True)
class ProviderTransactionPage:
    transactions: tuple[ProviderTransaction, ...]
    continuation_key: str | None


class BankProvider(Protocol):
    async def list_banks(self, country: str | None) -> list[ProviderBank]: ...

    async def start_authorization(self, req: AuthorizationRequest) -> AuthorizationStart: ...

    async def create_session(self, code: str) -> ProviderSession: ...

    async def delete_session(self, session_id: str) -> None: ...

    async def fetch_balances(self, account_uid: str) -> list[ProviderBalance]: ...

    async def fetch_transactions(
        self,
        account_uid: str,
        date_from: date,
        date_to: date,
        continuation_key: str | None,
    ) -> ProviderTransactionPage: ...

    async def aclose(self) -> None: ...
