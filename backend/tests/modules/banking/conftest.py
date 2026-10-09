from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import date
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.banking.deps import get_optional_provider, get_provider
from finpanel.modules.banking.provider import (
    AuthorizationRequest,
    AuthorizationStart,
    ProviderAccount,
    ProviderBalance,
    ProviderBank,
    ProviderSession,
    ProviderTransaction,
    ProviderTransactionPage,
)

MOCK_BANK = ProviderBank(
    name="Mock ASPSP",
    country="PT",
    bic="MOCKPTP1",
    logo=None,
    psu_types=("personal",),
    beta=False,
    max_consent_days=180,
)
ACCOUNT_ONE = ProviderAccount(
    uid="uid-1",
    identification_hash="hash-1",
    iban="PT50000000000000000000001",
    name="Conta a ordem",
    product="Current",
    currency="EUR",
)


def make_transaction(
    amount: str = "-12.34",
    *,
    booked: bool = True,
    booking_date: date | None = date(2026, 9, 1),
    value_date: date | None = None,
    transaction_date: date | None = None,
    entry_reference: str | None = None,
    provider_transaction_id: str | None = None,
    counterparty_name: str | None = "Supermercado",
    remittance_information: str | None = "CARD PURCHASE",
    counterparty_iban: str | None = None,
) -> ProviderTransaction:
    return ProviderTransaction(
        amount=Decimal(amount),
        currency="EUR",
        booked=booked,
        booking_date=booking_date,
        value_date=value_date,
        transaction_date=transaction_date,
        entry_reference=entry_reference,
        provider_transaction_id=provider_transaction_id,
        counterparty_name=counterparty_name,
        remittance_information=remittance_information,
        merchant_category_code=None,
        bank_transaction_code=None,
        raw={"stub": True},
        counterparty_iban=counterparty_iban,
    )


class FakeBankProvider:
    """An in-memory `BankProvider`. Every call is recorded; any call can be made to raise.

    Set `raise_on["fetch_balances"] = ProviderRateLimited(30)` to exercise a failure path.
    """

    def __init__(self) -> None:
        self.banks: list[ProviderBank] = [MOCK_BANK]
        self.session = ProviderSession(
            session_id="sess-1", accounts=(ACCOUNT_ONE,), valid_until=None
        )
        self.balances: list[ProviderBalance] = [
            ProviderBalance(Decimal("100.0000"), "EUR", "CLBD", date(2026, 9, 1))
        ]
        self.pages: list[ProviderTransactionPage] = [ProviderTransactionPage((), None)]
        self.raise_on: dict[str, Exception] = {}
        self.started: list[AuthorizationRequest] = []
        self.deleted: list[str] = []
        self.transaction_calls: list[tuple[str, date, date, str | None]] = []
        self.closed = False

    def _check(self, name: str) -> None:
        exc = self.raise_on.get(name)
        if exc is not None:
            raise exc

    async def list_banks(self, country: str | None) -> list[ProviderBank]:
        self._check("list_banks")
        return [b for b in self.banks if country is None or b.country == country]

    async def start_authorization(self, req: AuthorizationRequest) -> AuthorizationStart:
        self._check("start_authorization")
        self.started.append(req)
        return AuthorizationStart(url=f"https://bank.example/auth?state={req.state}")

    async def create_session(self, code: str) -> ProviderSession:
        self._check("create_session")
        return self.session

    async def delete_session(self, session_id: str) -> None:
        self._check("delete_session")
        self.deleted.append(session_id)

    async def fetch_balances(self, account_uid: str) -> list[ProviderBalance]:
        self._check("fetch_balances")
        return list(self.balances)

    async def fetch_transactions(
        self,
        account_uid: str,
        date_from: date,
        date_to: date,
        continuation_key: str | None,
    ) -> ProviderTransactionPage:
        self._check("fetch_transactions")
        self.transaction_calls.append((account_uid, date_from, date_to, continuation_key))
        index = 0 if continuation_key is None else int(continuation_key)
        return self.pages[index]

    async def aclose(self) -> None:
        self.closed = True


@pytest.fixture
def provider() -> FakeBankProvider:
    return FakeBankProvider()


@pytest.fixture
async def banking_client(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    provider: FakeBankProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[httpx.AsyncClient]:
    """A logged-in client whose banking routes talk to `FakeBankProvider`.

    Overrides the provider dependencies (`get_provider`, `get_optional_provider`) exactly the
    way the suite already overrides `get_session`, so no test ever reaches the network. The
    callback (`GET /banking/callback`) builds its provider by calling `build_provider` directly
    rather than through a FastAPI dependency - it needs to catch a configuration failure and
    turn it into a redirect instead of an error page, which is only possible for a plain
    function call, not for a value FastAPI injects via `Depends` - so
    `app.dependency_overrides` cannot reach it. The router's own reference to
    `build_provider` is patched here for the same fake, so callback tests never reach the
    network either.
    """
    app.dependency_overrides[get_provider] = lambda: provider
    app.dependency_overrides[get_optional_provider] = lambda: provider

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.router.build_provider", _fake_build_provider)
    yield logged_in
    app.dependency_overrides.pop(get_provider, None)
    app.dependency_overrides.pop(get_optional_provider, None)


@pytest.fixture
async def csrf_token(logged_in: httpx.AsyncClient) -> str:
    return str((await logged_in.get("/api/v1/auth/session")).json()["csrf_token"])
