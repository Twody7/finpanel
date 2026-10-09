from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import RedirectResponse

from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import app_settings, current_user, data_keys, require_csrf, settings_service
from finpanel.core.errors import AppError
from finpanel.core.security import client_ip
from finpanel.modules.auth.models import User
from finpanel.modules.banking import service
from finpanel.modules.banking.deps import (
    build_provider,
    get_optional_provider,
    get_provider,
    psu_headers_from,
)
from finpanel.modules.banking.errors import provider_error_to_app_error
from finpanel.modules.banking.jobs import JOB_NAME
from finpanel.modules.banking.provider import BankProvider, ProviderError
from finpanel.modules.banking.schemas import (
    AuthorizationIn,
    AuthorizationStartOut,
    BankOut,
    CallbackUrlOut,
    ConnectionDeletionAccountOut,
    ConnectionDeletionOut,
    ConnectionOut,
    DeletionItemOut,
)
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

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


ACCOUNTS_PATH = "/admin/accounts"


@router.get("/callback", include_in_schema=False)
async def callback(
    request: Request,
    code: str = Query(default=""),
    state: str = Query(default=""),
    db: AsyncSession = Depends(get_session),
    svc: SettingsService = Depends(settings_service),
    keys: DataKeyProvider = Depends(data_keys),
) -> RedirectResponse:
    """Public. The bank sends the user here after they authorise.

    Unauthenticated on purpose: session cookies are SameSite=Strict, so this cross-site
    redirect carries none, and demanding a session would break every connection. The
    single-use hashed state token consumed inside is the authentication, and the route has
    its own rate-limit rule in `main.py`.

    It always answers with a redirect into the SPA. Nothing about the failure beyond a fixed
    code reaches the query string: the provider's text and the returned code are not the
    user's to see and must not end up in browser history or a proxy log.
    """
    try:
        connection = await service.complete_authorization(
            db,
            lambda: build_provider(svc, psu_headers=psu_headers_from(request)),
            state=state,
            code=code,
            keys=keys,
            ip=client_ip(request),
        )
    except service.CallbackRefused as refused:
        await db.rollback()
        return RedirectResponse(
            f"{ACCOUNTS_PATH}?banking_error={refused.code}", status_code=status.HTTP_303_SEE_OTHER
        )
    except AppError:
        await db.rollback()
        return RedirectResponse(
            f"{ACCOUNTS_PATH}?banking_error=not_configured", status_code=status.HTTP_303_SEE_OTHER
        )
    # New accounts have `last_synced_at IS NULL`, so `due_accounts` would pick them up on the
    # next hourly tick regardless - this is what makes the first sync start within seconds
    # instead of leaving the household staring at a balance-less account for up to an hour.
    await jobs_service.enqueue(db, JOB_NAME, {})
    await db.commit()
    return RedirectResponse(
        f"{ACCOUNTS_PATH}?connected={connection.id}", status_code=status.HTTP_303_SEE_OTHER
    )


def _connection_out(row: service.ConnectionRow) -> ConnectionOut:
    c = row.connection
    return ConnectionOut(
        id=c.id,
        aspsp_name=c.aspsp_name,
        aspsp_country=c.aspsp_country,
        status=c.status,
        valid_until=c.valid_until,
        authorized_at=c.authorized_at,
        account_count=row.account_count,
        last_error=c.last_error,
    )


@router.get("/connections", response_model=list[ConnectionOut])
async def connections(
    user: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[ConnectionOut]:
    return [_connection_out(r) for r in await service.list_connections(db, user.household_id)]


@router.get("/connections/{connection_id}/deletion", response_model=ConnectionDeletionOut)
async def connection_deletion(
    connection_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ConnectionDeletionOut:
    """What `delete_accounts=true` would remove, counted over the connection's accounts as
    one set: a transfer between two of them is not counted as left to sort."""
    found = await service.connection_deletion(db, connection_id, user.household_id)
    return ConnectionDeletionOut(
        connection_id=found.connection.id,
        aspsp_name=found.connection.aspsp_name,
        accounts=[
            ConnectionDeletionAccountOut(
                id=a.id, display_name=a.display_name, archived_at=a.archived_at
            )
            for a in found.accounts
        ],
        items=[DeletionItemOut(key=k, count=n) for k, n in found.items],
    )


@router.post(
    "/connections/{connection_id}/reconnect",
    response_model=AuthorizationStartOut,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_csrf)],
)
async def reconnect(
    connection_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    provider: BankProvider = Depends(get_provider),
    settings: Settings = Depends(app_settings),
) -> AuthorizationStartOut:
    url = await service.reconnect(
        db,
        provider,
        connection_id=connection_id,
        actor_id=user.id,
        public_url=settings.public_url,
        household_id=user.household_id,
    )
    await db.commit()
    return AuthorizationStartOut(url=url)


@router.delete(
    "/connections/{connection_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def remove_connection(
    connection_id: uuid.UUID,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
    # Optional: disconnecting never depends on Enable Banking being set up or reachable.
    provider: BankProvider | None = Depends(get_optional_provider),
    keys: DataKeyProvider = Depends(data_keys),
    delete_accounts: bool = False,
    confirm_name: str | None = Query(default=None, max_length=200),
) -> Response:
    """Disconnect the bank. Its accounts and history stay unless `delete_accounts` is true.

    With `delete_accounts=true`, `confirm_name` must be the bank's name as shown (trimmed,
    any case), else 422 and nothing changes.
    """
    await service.remove_connection(
        db,
        provider,
        connection_id=connection_id,
        actor_id=user.id,
        keys=keys,
        household_id=user.household_id,
        delete_accounts=delete_accounts,
        confirm_name=confirm_name,
    )
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
