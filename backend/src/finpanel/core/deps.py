from __future__ import annotations

import secrets
from datetime import datetime

from fastapi import Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.config import Settings
from finpanel.core.db import get_session
from finpanel.core.errors import Forbidden, SignInUnfinished, Unauthorized
from finpanel.modules.auth.models import Session, User
from finpanel.modules.auth.service import resolve_session, sign_in_expired
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

SESSION_COOKIE = "finpanel_session"
PRE_AUTH_COOKIE = "finpanel_preauth"


def app_settings(request: Request) -> Settings:
    settings: Settings = request.app.state.settings
    return settings


def data_keys(request: Request) -> DataKeyProvider:
    keys: DataKeyProvider = request.app.state.data_keys
    return keys


def settings_service(
    db: AsyncSession = Depends(get_session),
    keys: DataKeyProvider = Depends(data_keys),
) -> SettingsService:
    return SettingsService(db, keys)


def set_session_cookie(response: Response, token: str, expires_at: datetime) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        token,
        expires=expires_at,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/", httponly=True, secure=True, samesite="strict")


def set_pre_auth_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        PRE_AUTH_COOKIE,
        token,
        max_age=300,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/api/v1/auth",
    )


def pre_auth_delete_header() -> dict[str, str]:
    """A Set-Cookie header that deletes the pre-auth cookie.

    `AppError`s are turned into a fresh `JSONResponse` by the global exception handler,
    which discards any cookie mutations made on the endpoint's injected `response` object.
    Building the header directly lets callers attach it via `AppError(headers=...)` so the
    cookie is still cleared on a failed request, not just a successful one.
    """
    resp = Response()
    resp.delete_cookie(
        PRE_AUTH_COOKIE, path="/api/v1/auth", httponly=True, secure=True, samesite="strict"
    )
    return {"Set-Cookie": resp.headers["set-cookie"]}


async def current_session(
    request: Request,
    db: AsyncSession = Depends(get_session),
    settings: Settings = Depends(app_settings),
    keys: DataKeyProvider = Depends(data_keys),
) -> Session:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise Unauthorized("Authentication required")
    sess = await resolve_session(db, token, settings, keys)
    if sess is None:
        raise Unauthorized("Authentication required")
    await db.commit()  # persist the slid idle window
    request.state.user_id = str(sess.user_id)
    return sess


async def signed_in_user(
    sess: Session = Depends(current_session),
    db: AsyncSession = Depends(get_session),
) -> User:
    """The session's person, whether or not they have finished signing in. Only the sign-in
    routes (who am I, password, 2FA enrolment, sign-out) take this; everything else takes
    `current_user`. A first sign-in left unfinished past its deadline is refused here too, so
    a session opened in time can't carry on after it (sign-out takes the session only)."""
    user = await db.get(User, sess.user_id)
    if user is None:
        raise Unauthorized("Authentication required")
    if sign_in_expired(user):
        # Imported here: auth.errors imports this module for `pre_auth_delete_header`.
        from finpanel.modules.auth.errors import SignInExpiredError

        raise SignInExpiredError()
    return user


async def current_user(user: User = Depends(signed_in_user)) -> User:
    """A person who has 2FA and no temporary password left to replace; anyone else's session
    is refused here, whatever the route."""
    if not user.sign_in_finished:
        raise SignInUnfinished("Finish signing in first")
    return user


async def require_csrf(request: Request, sess: Session = Depends(current_session)) -> None:
    header = request.headers.get("X-CSRF-Token", "")
    # As bytes: a header with any byte past ASCII (Starlette decodes headers as latin-1) is
    # refused like any wrong token, never a TypeError and a 500.
    if not header or not secrets.compare_digest(header.encode(), sess.csrf_token.encode()):
        raise Forbidden("Missing or invalid CSRF token")
