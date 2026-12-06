from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from sqlalchemy.exc import DBAPIError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse

TYPE_BASE = "https://finpanel.dev/problems"


class AppError(Exception):
    status = 400
    type = "bad-request"
    title = "Bad request"

    def __init__(
        self,
        detail: str = "",
        *,
        headers: dict[str, str] | None = None,
        extra: Mapping[str, Any] | None = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.headers = headers or {}
        # RFC 9457 extension members, for when the client needs a value apart from the prose.
        self.extra: Mapping[str, Any] = extra or {}


class BadRequest(AppError):
    pass


class Unauthorized(AppError):
    status, type, title = 401, "unauthorized", "Authentication required"


class Forbidden(AppError):
    status, type, title = 403, "forbidden", "Forbidden"


class SignInUnfinished(Forbidden):
    """A session whose person has yet to set up 2FA or replace a temporary password."""

    type, title = "sign-in-unfinished", "Finish signing in"


class NotFound(AppError):
    status, type, title = 404, "not-found", "Not found"


class Conflict(AppError):
    status, type, title = 409, "conflict", "Conflict"


class BadGateway(AppError):
    status, type, title = 502, "bad-gateway", "Upstream service failed"


class ServerError(AppError):
    """A failure the server can't put in a person's words: the detail is fixed copy, the cause
    goes to the log, never into the response."""

    status, type, title = 500, "server-error", "Something went wrong"


class RateLimited(AppError):
    status, type, title = 429, "rate-limited", "Too many requests"

    def __init__(self, retry_after: int) -> None:
        super().__init__("Slow down", headers={"Retry-After": str(retry_after)})


class Busy(AppError):
    """A row lock not granted within the transaction's lock_timeout: the person can simply try
    again (a lock-order mistake shows up here in seconds, rather than as a hang)."""

    status, type, title = 503, "busy", "Busy"

    def __init__(self) -> None:
        super().__init__(
            "finpanel is busy with this right now. Try again in a moment.",
            headers={"Retry-After": "5"},
        )


# PostgreSQL's lock_not_available: a lock_timeout (or NOWAIT) ran out.
LOCK_NOT_AVAILABLE = "55P03"


def _sqlstate(exc: DBAPIError) -> str | None:
    """The PostgreSQL error code behind a driver error, whichever layer carries it."""
    for err in (exc.orig, getattr(exc.orig, "__cause__", None)):
        code = getattr(err, "pgcode", None) or getattr(err, "sqlstate", None)
        if isinstance(code, str):
            return code
    return None


_LOCATION_PREFIXES = {"body", "query", "path", "header", "cookie"}


def _field_name(loc: Sequence[object]) -> str:
    parts = [str(p) for p in loc]
    if parts and parts[0] in _LOCATION_PREFIXES:
        parts = parts[1:]
    return ".".join(parts) or "request"


def _message(msg: str) -> str:
    # pydantic prefixes custom validator failures with "Value error, "; users don't need it.
    return msg.removeprefix("Value error, ")


def problem(
    status: int,
    type_: str,
    title: str,
    detail: str,
    request: Request,
    headers: Mapping[str, str] | None = None,
    extra: Mapping[str, Any] | None = None,
) -> JSONResponse:
    body: dict[str, Any] = {
        "type": f"{TYPE_BASE}/{type_}",
        "title": title,
        "status": status,
        "detail": detail,
        "instance": str(request.url.path),
        "request_id": getattr(request.state, "request_id", None),
    }
    if extra:
        # Extension members add to the problem; they never replace a standard member.
        body.update({k: v for k, v in extra.items() if k not in body})
    return JSONResponse(
        body, status_code=status, media_type="application/problem+json", headers=headers
    )


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(AppError)
    async def _app_error(request: Request, exc: AppError) -> JSONResponse:
        return problem(
            exc.status, exc.type, exc.title, exc.detail, request, exc.headers, extra=exc.extra
        )

    @app.exception_handler(DBAPIError)
    async def _database(request: Request, exc: DBAPIError) -> JSONResponse:
        if _sqlstate(exc) != LOCK_NOT_AVAILABLE:
            raise exc  # any other database failure stays an unhandled error, logged as one
        busy = Busy()
        return problem(busy.status, busy.type, busy.title, busy.detail, request, busy.headers)

    @app.exception_handler(HTTPException)
    async def _http(request: Request, exc: HTTPException) -> JSONResponse:
        slug = {401: "unauthorized", 403: "forbidden", 404: "not-found", 405: "method-not-allowed"}
        return problem(
            exc.status_code,
            slug.get(exc.status_code, "http-error"),
            str(exc.detail),
            "",
            request,
            exc.headers,
        )

    @app.exception_handler(RequestValidationError)
    async def _validation(request: Request, exc: RequestValidationError) -> JSONResponse:
        # RFC 9457 extension member: one entry per offending field so clients can place
        # messages next to the right input. The pydantic location prefix ("body", "query")
        # means nothing to users, so it is dropped from both the field name and the summary.
        errors = [
            {"field": _field_name(e["loc"]), "message": _message(str(e["msg"]))}
            for e in exc.errors()
        ]
        detail = "; ".join(f"{e['field']}: {e['message']}" for e in errors)
        return problem(
            422, "validation-error", "Invalid request", detail, request, extra={"errors": errors}
        )
