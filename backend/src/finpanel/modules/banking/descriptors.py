"""The Enable Banking connection test behind the Integrations card's button, and what banking
counts of a child's (the accounts in their name)."""

from __future__ import annotations

import contextlib

from finpanel.core.errors import AppError
from finpanel.core.registry import ProbeReason, ProbeResult, SettingsRegistry, child_dependents
from finpanel.modules.banking import service
from finpanel.modules.banking.deps import CredentialMissing, build_provider
from finpanel.modules.banking.provider import (
    ProviderAuthError,
    ProviderError,
    ProviderMisconfigured,
    ProviderRateLimited,
    ProviderUnavailable,
)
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
    except CredentialMissing as exc:
        # Nothing was built, so there is nothing to close.
        reasons: dict[str, ProbeReason] = {
            "app_id": "missing_app_id",
            "key": "missing_key",
            "both": "missing_both",
        }
        reason = reasons[exc.missing]
        return ProbeResult(status="failed", detail=str(exc.detail), reason=reason)
    except AppError as exc:
        return ProbeResult(status="failed", detail=str(exc.detail))
    try:
        async with contextlib.aclosing(provider):
            banks = await provider.list_banks(None)
    except ProviderError as exc:
        # The adapter's messages are already free of response bodies and key material, and
        # `code` is its sanitised error code only.
        return _failure(exc)
    return ProbeResult(status="ok", detail=f"{len(banks)} banks available")


def _failure(exc: ProviderError) -> ProbeResult:
    detail = str(exc)
    if isinstance(exc, ProviderAuthError):
        return ProbeResult(status="failed", detail=detail, reason="auth_rejected")
    if isinstance(exc, ProviderRateLimited):
        return ProbeResult(
            status="failed", detail=detail, reason="rate_limited", retry_after=exc.retry_after
        )
    if isinstance(exc, ProviderMisconfigured):
        return ProbeResult(status="failed", detail=detail, reason="refused", code=exc.code)
    if isinstance(exc, ProviderUnavailable):
        return ProbeResult(status="failed", detail=detail, reason="unreachable")
    # Any other refusal (for example a redirect URL the application does not allow).
    return ProbeResult(status="failed", detail=detail, reason="refused")


def register_probes(reg: SettingsRegistry) -> None:
    reg.register_probe(GROUP, probe_enable_banking)


def register() -> None:
    """Idempotent: the API and the worker both call it."""
    child_dependents.register("banking", service.child_counts)
