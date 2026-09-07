from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import (
    app_settings,
    clear_session_cookie,
    current_session,
    current_user,
    require_csrf,
    set_pre_auth_cookie,
    set_session_cookie,
)
from finpanel.core.errors import NotFound, Unauthorized
from finpanel.core.security import client_ip
from finpanel.modules.auth import service
from finpanel.modules.auth.models import Session, User
from finpanel.modules.auth.schemas import (
    LoginRequest,
    LoginResponse,
    SessionInfo,
    SessionOut,
    UserOut,
)
from finpanel.modules.household import service as household_service

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login", response_model=LoginResponse)
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(app_settings),
) -> LoginResponse:
    outcome = await service.authenticate(
        db,
        email=body.email,
        password=body.password,
        ip=client_ip(request),
        user_agent=request.headers.get("User-Agent"),
        settings=settings,
    )
    await db.commit()
    match outcome:
        case service.SessionCreated(token=token, expires_at=exp):
            set_session_cookie(response, token, exp)
            return LoginResponse(status="ok")
        case service.TotpRequired(pre_auth_token=t):
            set_pre_auth_cookie(response, t)
            return LoginResponse(status="totp_required")
        case service.LoginFailed():
            raise Unauthorized("Invalid email or password")


@router.get("/session", response_model=SessionInfo)
async def session_info(
    sess: Session = Depends(current_session),
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> SessionInfo:
    household = await household_service.get_household(db)
    return SessionInfo(
        user=UserOut(
            id=user.id,
            email=user.email,
            totp_enabled=user.totp_enabled,
            setup_completed=bool(household and household.setup_completed),
        ),
        csrf_token=sess.csrf_token,
    )


@router.post(
    "/logout", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def logout(
    response: Response,
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> Response:
    await service.revoke_session(db, sess.id, sess.user_id)
    await db.commit()
    clear_session_cookie(response)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.get("/sessions", response_model=list[SessionOut])
async def sessions(
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> list[SessionOut]:
    rows = await service.list_sessions(db, sess.user_id)
    return [
        SessionOut(
            id=r.id,
            created_at=r.created_at,
            last_seen_at=r.last_seen_at,
            user_agent=r.user_agent,
            ip=str(r.ip) if r.ip else None,
            current=r.id == sess.id,
        )
        for r in rows
    ]


@router.delete(
    "/sessions/{session_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf)],
)
async def revoke(
    session_id: uuid.UUID,
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> Response:
    if not await service.revoke_session(db, session_id, sess.user_id):
        raise NotFound("Session not found")
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


__all__ = ["router"]
