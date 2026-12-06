from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.deps import (
    PRE_AUTH_COOKIE,
    app_settings,
    clear_session_cookie,
    current_session,
    current_user,
    data_keys,
    pre_auth_delete_header,
    require_csrf,
    set_pre_auth_cookie,
    set_session_cookie,
    signed_in_user,
)
from finpanel.core.errors import BadRequest, NotFound, Unauthorized
from finpanel.core.security import client_ip
from finpanel.modules.auth import service, tours
from finpanel.modules.auth.errors import (
    AccountLockedError,
    SignInExpiredError,
    TotpExpiredError,
    TotpInvalidError,
)
from finpanel.modules.auth.models import Session, User
from finpanel.modules.auth.schemas import (
    ChangePassword,
    EnrolRequest,
    EnrolResponse,
    LoginRequest,
    LoginResponse,
    RecoveryCodes,
    SessionInfo,
    SessionOut,
    TotpCode,
    TourId,
    ToursOffIn,
    ToursOut,
    UserOut,
)
from finpanel.modules.household import service as household_service
from finpanel.modules.settings.service import DataKeyProvider

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/login", response_model=LoginResponse)
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(app_settings),
    keys: DataKeyProvider = Depends(data_keys),
) -> LoginResponse:
    outcome = await service.authenticate(
        db,
        username=body.username,
        password=body.password,
        ip=client_ip(request),
        user_agent=request.headers.get("User-Agent"),
        settings=settings,
        keys=keys,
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
            raise Unauthorized("Invalid username or password")
        case service.SignInExpired():
            raise SignInExpiredError()


@router.get("/session", response_model=SessionInfo)
async def session_info(
    sess: Session = Depends(current_session),
    user: User = Depends(signed_in_user),
    db: AsyncSession = Depends(get_session),
) -> SessionInfo:
    household = await household_service.get_household(db)
    return SessionInfo(
        user=UserOut(
            id=user.id,
            username=user.username,
            totp_enabled=user.totp_enabled,
            must_change_password=user.must_change_password,
            setup_completed=bool(household and household.setup_completed),
            tours=tours.tours_of(user),
        ),
        csrf_token=sess.csrf_token,
    )


@router.put("/tours/{tour_id}", response_model=ToursOut, dependencies=[Depends(require_csrf)])
async def mark_tour_seen(
    tour_id: TourId,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ToursOut:
    out = await tours.mark_seen(db, user.id, tour_id)
    await db.commit()
    return out


@router.put("/tours", response_model=ToursOut, dependencies=[Depends(require_csrf)])
async def set_tours_off(
    body: ToursOffIn,
    user: User = Depends(current_user),
    db: AsyncSession = Depends(get_session),
) -> ToursOut:
    out = await tours.set_off(db, user.id, body.off)
    await db.commit()
    return out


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


@router.get("/sessions", response_model=list[SessionOut], dependencies=[Depends(current_user)])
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
    dependencies=[Depends(current_user), Depends(require_csrf)],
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


@router.post("/totp", response_model=LoginResponse)
async def totp_login(
    body: TotpCode,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(app_settings),
    keys: DataKeyProvider = Depends(data_keys),
) -> LoginResponse:
    token = request.cookies.get(PRE_AUTH_COOKIE)
    if not token:
        raise TotpExpiredError()
    outcome = await service.complete_totp_login(
        db,
        pre_auth_token=token,
        code=body.code,
        ip=client_ip(request),
        user_agent=request.headers.get("User-Agent"),
        settings=settings,
        keys=keys,
    )
    await db.commit()
    # The exception handler builds its own response, so cookie mutations made on `response`
    # here would never reach the client; each error carries the delete-cookie header itself
    # so the pre-auth cookie is still cleared on failure (the pre-auth token itself is
    # already consumed server-side either way).
    match outcome:
        case service.SessionCreated(token=session_token, expires_at=exp):
            response.delete_cookie(PRE_AUTH_COOKIE, path="/api/v1/auth")
            set_session_cookie(response, session_token, exp)
            return LoginResponse(status="ok")
        case service.PreAuthExpired():
            raise TotpExpiredError()
        case service.CodeRefused():
            raise TotpInvalidError()
        case service.AccountLocked(until=until):
            raise AccountLockedError(until)
        case service.SignInExpired():
            raise SignInExpiredError(headers=pre_auth_delete_header())


@router.post("/totp/enroll", response_model=EnrolResponse, dependencies=[Depends(require_csrf)])
async def totp_enroll(
    request: Request,
    body: EnrolRequest | None = None,
    user: User = Depends(signed_in_user),
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
    keys: DataKeyProvider = Depends(data_keys),
) -> EnrolResponse:
    uri = await service.start_totp_enrolment(
        db, user, keys, body.password if body else None, sess.id, client_ip(request)
    )
    await db.commit()
    return EnrolResponse(otpauth_uri=uri)


@router.post("/totp/confirm", response_model=RecoveryCodes, dependencies=[Depends(require_csrf)])
async def totp_confirm(
    body: TotpCode,
    user: User = Depends(signed_in_user),
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
    keys: DataKeyProvider = Depends(data_keys),
) -> RecoveryCodes:
    codes = await service.confirm_totp(db, user, body.code, keys, sess.id)
    if codes is None:
        raise BadRequest("Invalid code")
    await db.commit()
    return RecoveryCodes(recovery_codes=codes)


@router.post(
    "/password", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf)]
)
async def change_password(
    body: ChangePassword,
    request: Request,
    user: User = Depends(signed_in_user),
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> Response:
    if not await service.change_password(
        db, user, body.current_password, body.new_password, sess.id, client_ip(request)
    ):
        raise BadRequest("Invalid current password")
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


__all__ = ["router"]
