from __future__ import annotations

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import app_settings, current_user, require_csrf
from finpanel.modules.auth.models import User
from finpanel.modules.banking import service
from finpanel.modules.banking.deps import get_provider
from finpanel.modules.banking.errors import provider_error_to_app_error
from finpanel.modules.banking.provider import BankProvider, ProviderError
from finpanel.modules.banking.schemas import (
    AuthorizationIn,
    AuthorizationStartOut,
    BankOut,
    CallbackUrlOut,
)

router = APIRouter(prefix="/banking", tags=["banking"])


@router.get("/banks", response_model=list[BankOut])
async def banks(
    country: str = Query(min_length=2, max_length=2),
    _: User = Depends(current_user),
    provider: BankProvider = Depends(get_provider),
) -> list[BankOut]:
    try:
        found = await provider.list_banks(country.upper())
    except ProviderError as exc:
        raise provider_error_to_app_error(exc) from exc
    return [
        BankOut(
            name=b.name,
            country=b.country,
            bic=b.bic,
            logo=b.logo,
            psu_types=list(b.psu_types),
            beta=b.beta,
            max_consent_days=b.max_consent_days,
        )
        for b in found
    ]


@router.get("/callback-url", response_model=CallbackUrlOut)
async def callback_url(
    _: User = Depends(current_user), settings: Settings = Depends(app_settings)
) -> CallbackUrlOut:
    """The exact redirect URL this instance sends.

    The settings card shows this rather than deriving one from the browser's origin: behind a
    reverse proxy the two differ, and registering the wrong one makes every connection
    attempt fail on a redirect mismatch with nothing on screen to explain it.
    """
    return CallbackUrlOut(url=service.callback_url(settings.public_url))


@router.post(
    "/authorizations",
    response_model=AuthorizationStartOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def start_authorization(
    body: AuthorizationIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    provider: BankProvider = Depends(get_provider),
    settings: Settings = Depends(app_settings),
) -> AuthorizationStartOut:
    url = await service.start_authorization(
        db,
        provider,
        household_id=user.household_id,
        actor_id=user.id,
        aspsp_name=body.aspsp_name,
        aspsp_country=body.aspsp_country.upper(),
        psu_type=body.psu_type,
        public_url=settings.public_url,
    )
    await db.commit()
    return AuthorizationStartOut(url=url)
