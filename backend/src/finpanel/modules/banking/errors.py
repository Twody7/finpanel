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
    ProviderMisconfigured,
    ProviderRateLimited,
    ProviderRedirectNotAllowed,
)


class ConfirmNameMismatch(AppError):  # noqa: N818
    """A deletion whose typed name doesn't match what it deletes.

    Checked by the server, not only by the dialog: a page cached from before deletion existed
    still sends a bare DELETE meaning "archive", and must be refused rather than obeyed.
    """

    status, type, title = 422, "confirm-name-mismatch", "Name does not match"

    def __init__(self) -> None:
        super().__init__("Type the name exactly as shown to confirm the deletion.")


def check_confirm_name(typed: str | None, expected: str) -> None:
    """Trimmed and case-insensitive; anything else (including nothing) is refused."""
    if (
        typed is None
        or not typed.strip()
        or typed.strip().casefold() != expected.strip().casefold()
    ):
        raise ConfirmNameMismatch()


class RedirectNotAllowed(Conflict):
    """Enable Banking refuses the callback address; the operator must allow it there.

    Its own problem type so the page can show a dedicated message, and the address as its
    own `callback_url` member so nobody has to parse it out of the detail.
    """

    type, title = "redirect-not-allowed", "Redirect URL not allowed"

    def __init__(self, callback_url: str | None) -> None:
        where = callback_url or "finpanel's callback address (shown on the Integrations tab)"
        super().__init__(
            "Enable Banking doesn't allow finpanel's callback address. "
            f"Add {where} to your application's Allowed redirect URLs "
            "in the Enable Banking control panel.",
            extra={"callback_url": callback_url},
        )


class ProviderMisconfiguredError(Conflict):
    """Enable Banking refused the request for a reason it named: configuration, not an outage.

    The detail names the provider's error code and nothing else from its answer.
    """

    type, title = "provider-misconfigured", "Provider not set up"

    def __init__(self, code: str) -> None:
        super().__init__(f"Enable Banking answered {code}.")


def provider_error_to_app_error(exc: ProviderError, *, callback_url: str | None = None) -> AppError:
    """`callback_url` is the address this instance sent, for the call that sends one."""
    if isinstance(exc, ProviderRateLimited):
        return RateLimited(exc.retry_after)
    if isinstance(exc, ProviderRedirectNotAllowed):
        return RedirectNotAllowed(callback_url)
    if isinstance(exc, ProviderMisconfigured):
        return ProviderMisconfiguredError(exc.code)
    if isinstance(exc, ProviderAuthError):
        # A precondition on this installation, not an outage: the operator fixes it on the
        # Integrations card, so the UI needs to be able to tell it apart from a 502.
        return Conflict("Enable Banking is not set up correctly. Check the Integrations tab.")
    if isinstance(exc, ProviderConsentError):
        return Conflict("This bank connection has expired. Reconnect the bank.")
    return BadGateway("The bank could not be reached. Try again shortly.")
