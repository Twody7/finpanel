"""The Enable Banking connection test behind the Integrations card's button."""

from __future__ import annotations

import contextlib

from finpanel.core.errors import AppError
from finpanel.core.registry import ProbeResult, SettingsRegistry
from finpanel.modules.banking.deps import build_provider
from finpanel.modules.banking.provider import ProviderError
from finpanel.modules.settings.service import SettingsService

GROUP = "enable_banking"


async def probe_enable_banking(svc: SettingsService) -> ProbeResult:
    """Sign a token and ask the provider for its bank list.

    That exercises the whole chain the operator just configured: the stored private key, the
    application id used as the JWT `kid`, and the provider accepting the signature. It reads
    nothing and changes nothing.
    """
    try:
        provider = await build_provider(svc)
    except AppError as exc:
        # Nothing was built (no application id or private key stored), so there is nothing
        # to close.
        return ProbeResult(status="failed", detail=str(exc.detail))
    try:
        async with contextlib.aclosing(provider):
            banks = await provider.list_banks(None)
    except ProviderError as exc:
        # The adapter's messages are already free of response bodies and key material.
        return ProbeResult(status="failed", detail=str(exc))
    return ProbeResult(status="ok", detail=f"{len(banks)} banks available")


def register_probes(reg: SettingsRegistry) -> None:
    reg.register_probe(GROUP, probe_enable_banking)
