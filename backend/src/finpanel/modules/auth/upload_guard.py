"""Large uploads' sign-in checks, made before a byte of their body is read.

FastAPI reads a request's body (and spools each multipart file past 1 MB to the api's /tmp)
before it solves a route's dependencies, so `current_user` and `require_csrf` would refuse a
stranger's import only after taking all of it in. For the paths given here (the import
previews, up to 11 MB behind nginx, and the broker import's commit), this checks from the
request line and headers alone what those dependencies check: a live session of a person who
has finished signing in, and its CSRF token. The routes check it all again; this only spares
the body. The restore routes have their own guard (`backup/guard.py`)."""

from __future__ import annotations

import secrets
from collections.abc import Iterable

from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from finpanel.core.deps import SESSION_COOKIE
from finpanel.core.errors import AppError, Forbidden, SignInUnfinished, Unauthorized, problem
from finpanel.modules.auth import service
from finpanel.modules.auth.models import User


class SignedInUploadGuard:
    def __init__(self, app: ASGIApp, paths: Iterable[str]) -> None:
        self.app = app
        self.paths = frozenset(paths)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST" or scope["path"] not in self.paths:
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        try:
            await _check(request)
        except AppError as exc:
            response = problem(
                exc.status, exc.type, exc.title, exc.detail, request, exc.headers, exc.extra
            )
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


async def _check(request: Request) -> None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise Unauthorized("Authentication required")
    app = request.app
    async with app.state.session_factory() as db:
        sess = await service.resolve_session(db, token, app.state.settings, app.state.data_keys)
        if sess is None:
            raise Unauthorized("Authentication required")
        await db.commit()
        csrf = sess.csrf_token
        user = await db.get(User, sess.user_id)
        if user is None:
            raise Unauthorized("Authentication required")
        # As `core.deps.signed_in_user` and `current_user`.
        if service.sign_in_expired(user) or not user.sign_in_finished:
            raise SignInUnfinished("Finish signing in first")
    header = request.headers.get("X-CSRF-Token", "")
    if not header or not secrets.compare_digest(header.encode(), csrf.encode()):
        raise Forbidden("Missing or invalid CSRF token")
