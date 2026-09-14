from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.errors import NotFound
from finpanel.modules.banking.errors import provider_error_to_app_error
from finpanel.modules.banking.models import BankAuthorization
from finpanel.modules.banking.provider import (
    AuthorizationRequest,
    BankProvider,
    ProviderBank,
    ProviderError,
)

# Long enough for a bank's login and SCA, short enough that an abandoned attempt cannot be
# picked up later.
AUTHORIZATION_TTL_MINUTES = 10
CALLBACK_PATH = "/api/v1/banking/callback"


def callback_url(public_url: str) -> str:
    """The redirect URL this instance sends, and therefore the one the operator registers.

    Built from FINPANEL_PUBLIC_URL rather than from the request, because the operator pastes
    this exact string into Enable Banking's control panel and the provider rejects anything
    that does not match it character for character.
    """
    return f"{public_url.rstrip('/')}{CALLBACK_PATH}"


def hash_state(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def find_bank(provider: BankProvider, aspsp_name: str, aspsp_country: str) -> ProviderBank:
    try:
        banks = await provider.list_banks(aspsp_country)
    except ProviderError as exc:
        raise provider_error_to_app_error(exc) from exc
    for bank in banks:
        if bank.name == aspsp_name:
            return bank
    raise NotFound("That bank is not available for this country")


async def start_authorization(
    session: AsyncSession,
    provider: BankProvider,
    *,
    household_id: uuid.UUID,
    actor_id: uuid.UUID,
    aspsp_name: str,
    aspsp_country: str,
    psu_type: str,
    public_url: str,
    reconnects_id: uuid.UUID | None = None,
) -> str:
    """Record the pending attempt and return the provider URL to send the browser to."""
    bank = await find_bank(provider, aspsp_name, aspsp_country)
    now = datetime.now(UTC)
    # Always the bank's maximum. Every shorter consent costs the household another trip
    # through the bank's authentication and buys nothing they could weigh, so it is not
    # offered as a choice.
    valid_until = now + timedelta(days=bank.max_consent_days)
    # 32 random bytes. The raw token travels to the bank and comes back in the redirect;
    # only its digest is stored, so a copy of this table cannot be replayed into a connection.
    state = secrets.token_urlsafe(32)
    row = BankAuthorization(
        household_id=household_id,
        state_hash=hash_state(state),
        aspsp_name=bank.name,
        aspsp_country=bank.country,
        psu_type=psu_type,
        requested_valid_until=valid_until,
        expires_at=now + timedelta(minutes=AUTHORIZATION_TTL_MINUTES),
        reconnects_id=reconnects_id,
    )
    session.add(row)
    try:
        start = await provider.start_authorization(
            AuthorizationRequest(
                aspsp_name=bank.name,
                aspsp_country=bank.country,
                psu_type=psu_type,
                valid_until=valid_until,
                state=state,
                redirect_url=callback_url(public_url),
            )
        )
    except ProviderError as exc:
        raise provider_error_to_app_error(exc) from exc
    await audit(
        session,
        "banking.authorization_started",
        actor_user_id=actor_id,
        target_type="bank_authorization",
        target_id=str(row.id),
        metadata={"aspsp": bank.name, "country": bank.country},
    )
    await session.flush()
    return start.url
