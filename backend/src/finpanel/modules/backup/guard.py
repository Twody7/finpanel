"""The restore routes' checks, made before a byte of their body is read.

FastAPI parses a multipart form, spooling each file past 1 MB to the api's /tmp, before it
solves a route's dependencies. A restore's body is up to 210 MB. So whoever sends one must
first show they may, from the request line and headers alone:
- `POST /backup/restore`: a live session of a person who has finished signing in, and its CSRF
  token, then 5 tries an hour per person (counted only once both pass, so nobody else's
  requests spend them);
- `POST /setup/restore`: the setup token in the `X-Setup-Token` header (never a form field,
  never logged), and no login yet. Its 5 tries an hour per address are main.py's rule, counted
  before this guard: the token is what they protect;
- both: the restore slot (`slot.py`), free. A second restore is refused here, not after its
  upload.
The routes check all of it again (`restore_router.py`). This only spares the body."""

from __future__ import annotations

import secrets

from starlette.requests import Request
from starlette.types import ASGIApp, Receive, Scope, Send

from finpanel.core import bootstrap_token
from finpanel.core.deps import SESSION_COOKIE
from finpanel.core.errors import (
    AppError,
    Conflict,
    Forbidden,
    RateLimited,
    SignInUnfinished,
    Unauthorized,
    problem,
)
from finpanel.core.security import RateLimiter
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.models import User
from finpanel.modules.backup import restore
from finpanel.modules.backup.slot import SLOT
from finpanel.modules.household import service as household_service

ADMIN_PATH, SETUP_PATH = restore.RESTORE_PATHS
SETUP_TOKEN_HEADER = "X-Setup-Token"  # noqa: S105 - a header name, not a token
SETUP_DONE = "This finpanel is already set up. Sign in and restore from Admin → Backups."


class RestoreGuard:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        # Per signed-in person, so a stranger's requests never spend an owner's tries.
        self.admin_tries = RateLimiter(restore.RESTORE_RATE_PER_HOUR, 3600)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if (
            scope["type"] != "http"
            or scope["method"] != "POST"
            or scope["path"] not in restore.RESTORE_PATHS
        ):
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        try:
            if scope["path"] == ADMIN_PATH:
                await self._admin(request)
            else:
                await self._setup(request)
            ticket = SLOT.take()
            if ticket is None:
                raise Conflict(restore.RUNNING, extra={"reason": "running"})
        except AppError as exc:
            response = problem(
                exc.status, exc.type, exc.title, exc.detail, request, exc.headers, exc.extra
            )
            await response(scope, receive, send)
            return
        request.state.restore_slot = ticket
        try:
            await self.app(scope, receive, send)
        finally:
            if not ticket.handed_over:
                SLOT.release(ticket)

    async def _admin(self, request: Request) -> None:
        token = request.cookies.get(SESSION_COOKIE)
        if not token:
            raise Unauthorized("Authentication required")
        app = request.app
        async with app.state.session_factory() as db:
            sess = await auth_service.resolve_session(
                db, token, app.state.settings, app.state.data_keys
            )
            if sess is None:
                raise Unauthorized("Authentication required")
            await db.commit()
            user_id, csrf = str(sess.user_id), sess.csrf_token
            # As `core.deps.current_user`: a person yet to finish signing in can't restore.
            user = await db.get(User, sess.user_id)
            if user is None:
                raise Unauthorized("Authentication required")
            if not user.sign_in_finished:
                raise SignInUnfinished("Finish signing in first")
        header = request.headers.get("X-CSRF-Token", "")
        if not header or not secrets.compare_digest(header.encode(), csrf.encode()):
            raise Forbidden("Missing or invalid CSRF token")
        allowed, retry = self.admin_tries.allow(user_id)
        if not allowed:
            raise RateLimited(retry)

    async def _setup(self, request: Request) -> None:
        given = request.headers.get(SETUP_TOKEN_HEADER, "")
        state = request.app.state
        if not bootstrap_token.accepts(state.settings, state.bootstrap_token, given):
            raise Forbidden("Setup token required")
        async with request.app.state.session_factory() as db:
            if await household_service.has_users(db):
                raise Conflict(SETUP_DONE, extra={"reason": "setup_done"})
