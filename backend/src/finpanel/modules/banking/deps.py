"""How a `BankProvider` is built from the operator's stored settings.

Every router depends on `get_provider`, and the test suite overrides that dependency with
`FakeBankProvider` the same way it already overrides `get_session`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping

from fastapi import Depends, Request

from finpanel.core.deps import settings_service
from finpanel.core.security import client_ip
from finpanel.modules.banking.enablebanking import EnableBankingProvider
from finpanel.modules.banking.provider import BankProvider, ProviderAuthError
from finpanel.modules.settings.service import SettingsService

APP_ID = "enable_banking.app_id"
PRIVATE_KEY = "enable_banking.private_key"


def psu_headers_from(request: Request) -> dict[str, str]:
    """The headers some banks require on calls made while the end user is present.

    Background syncs build a provider without these, which is correct: an account information
    request made with nobody there must not claim a user is present.
    """
    headers = {}
    ip = client_ip(request)
    if ip:
        headers["psu-ip-address"] = ip
    user_agent = request.headers.get("User-Agent", "")
    if user_agent:
        headers["psu-user-agent"] = user_agent
    return headers


async def build_provider(
    svc: SettingsService, *, psu_headers: Mapping[str, str] | None = None
) -> BankProvider:
    app_id = await svc.get(APP_ID)
    private_key_pem = await svc.get(PRIVATE_KEY)
    if not app_id or not private_key_pem:
        # Same class the adapter raises for rejected credentials: in both cases the operator
        # fixes it on the Integrations card, and the caller maps it to one message.
        raise ProviderAuthError("Enable Banking is not configured")
    return EnableBankingProvider(str(app_id), str(private_key_pem), psu_headers=psu_headers)


async def get_provider(
    request: Request, svc: SettingsService = Depends(settings_service)
) -> AsyncIterator[BankProvider]:
    provider = await build_provider(svc, psu_headers=psu_headers_from(request))
    try:
        yield provider
    finally:
        # Yield dependencies are torn down by FastAPI at the end of every request, which is
        # what makes this deterministic instead of leaving the connection for GC to close.
        await provider.aclose()
