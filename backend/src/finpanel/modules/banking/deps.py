"""How a `BankProvider` is built from the operator's stored settings.

Some routes depend on `get_provider`, and the test suite overrides that dependency with
`FakeBankProvider` the same way it already overrides `get_session`.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Mapping
from typing import Literal

from fastapi import Depends, Request

from finpanel.core.deps import settings_service
from finpanel.core.errors import Conflict
from finpanel.core.security import client_ip
from finpanel.modules.banking.enablebanking import EnableBankingProvider
from finpanel.modules.banking.provider import BankProvider
from finpanel.modules.settings.service import SettingsService

APP_ID = "enable_banking.app_id"
PRIVATE_KEY = "enable_banking.private_key"


class CredentialMissing(Conflict):
    """No usable Application ID or private key is stored; `missing` says which, or both."""

    def __init__(self, missing: Literal["app_id", "key", "both"], detail: str) -> None:
        super().__init__(detail)
        self.missing = missing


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
    app_id = str(await svc.get(APP_ID) or "").strip()
    private_key_pem = await svc.get(PRIVATE_KEY)
    # Said where it is fixed (Integrations) and wherever a sync reports it: name what is
    # missing, never "check the Integrations tab" to someone already on it.
    if not app_id and not private_key_pem:
        raise CredentialMissing(
            "both",
            "Enable Banking needs its Application ID and private key: add both, then save.",
        )
    if not app_id:
        raise CredentialMissing(
            "app_id",
            "Enable Banking's Application ID is empty: paste it from the Enable Banking "
            "control panel, then save.",
        )
    if not private_key_pem:
        raise CredentialMissing(
            "key",
            "Enable Banking has no private key yet: generate a key pair (or add your own), "
            "then save.",
        )
    return EnableBankingProvider(app_id, str(private_key_pem), psu_headers=psu_headers)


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


async def get_optional_provider(
    request: Request, svc: SettingsService = Depends(settings_service)
) -> AsyncIterator[BankProvider | None]:
    """A provider when Enable Banking is set up, else None.

    For routes where the provider is a courtesy, not a precondition: removing a connection
    must work after the operator switched to another application or cleared the settings,
    and closing the session at the bank is best effort there anyway.
    """
    try:
        provider = await build_provider(svc, psu_headers=psu_headers_from(request))
    except Conflict:
        yield None
        return
    try:
        yield provider
    finally:
        await provider.aclose()
