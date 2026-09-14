"""One place that decides what a provider failure looks like over HTTP.

Both the provider dependency and every service function raise through this, so a rate limit
is always a 429 with `Retry-After` and an outage is always a 502, wherever it happened.
"""

from __future__ import annotations

from finpanel.core.errors import AppError, BadGateway, Conflict, RateLimited
from finpanel.modules.banking.provider import (
    ProviderAuthError,
    ProviderConsentError,
    ProviderError,
    ProviderRateLimited,
)


def provider_error_to_app_error(exc: ProviderError) -> AppError:
    if isinstance(exc, ProviderRateLimited):
        return RateLimited(exc.retry_after)
    if isinstance(exc, ProviderAuthError):
        # A precondition on this installation, not an outage: the operator fixes it on the
        # Integrations card, so the UI needs to be able to tell it apart from a 502.
        return Conflict("Enable Banking is not set up correctly. Check the Integrations tab.")
    if isinstance(exc, ProviderConsentError):
        return Conflict("This bank connection has expired. Reconnect the bank.")
    return BadGateway("The bank could not be reached. Try again shortly.")
