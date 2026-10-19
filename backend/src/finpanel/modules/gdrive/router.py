from __future__ import annotations

import uuid
from collections.abc import Callable

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf, settings_service
from finpanel.modules.gdrive import errors, service
from finpanel.modules.gdrive.deps import get_clock, pending_store
from finpanel.modules.gdrive.provider import DriveError
from finpanel.modules.gdrive.schemas import ConnectIn, ConnectOut, GdriveStatusOut, PollOut
from finpanel.modules.gdrive.service import PendingStore
from finpanel.modules.settings.service import SettingsService

router = APIRouter(prefix="/integrations/google-drive", tags=["gdrive"])


def _actor(request: Request) -> uuid.UUID:
    # Set by core.deps.current_session, which every route here depends on.
    return uuid.UUID(request.state.user_id)


@router.get("/status", response_model=GdriveStatusOut, dependencies=[Depends(current_user)])
async def get_status(svc: SettingsService = Depends(settings_service)) -> GdriveStatusOut:
    return await service.status(svc)


@router.post(
    "/connect",
    response_model=ConnectOut,
    dependencies=[Depends(current_user), Depends(require_csrf)],
)
async def connect(
    body: ConnectIn,
    svc: SettingsService = Depends(settings_service),
    store: PendingStore = Depends(pending_store),
    clock: Callable[[], float] = Depends(get_clock),
) -> ConnectOut:
    try:
        start = await service.start_connect(svc, store, body.folder_name, now=clock())
    except DriveError as exc:
        raise errors.http_error(exc) from None
    return ConnectOut(
        user_code=start.user_code,
        verification_url=start.verification_url,
        expires_in=start.expires_in,
        interval=start.interval,
    )


@router.post(
    "/connect/poll",
    response_model=PollOut,
    dependencies=[Depends(current_user), Depends(require_csrf)],
)
async def poll(
    request: Request,
    svc: SettingsService = Depends(settings_service),
    db: AsyncSession = Depends(get_session),
    store: PendingStore = Depends(pending_store),
    clock: Callable[[], float] = Depends(get_clock),
) -> PollOut:
    try:
        state, interval = await service.poll_connect(svc, db, store, _actor(request), now=clock())
    except DriveError as exc:
        raise errors.http_error(exc) from None
    await db.commit()
    return PollOut(state=state, interval=interval, status=await service.status(svc))


@router.delete(
    "",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(current_user), Depends(require_csrf)],
)
async def disconnect(
    request: Request,
    svc: SettingsService = Depends(settings_service),
    db: AsyncSession = Depends(get_session),
    store: PendingStore = Depends(pending_store),
) -> Response:
    await service.disconnect(svc, db, _actor(request), store=store)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
