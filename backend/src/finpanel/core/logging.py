from __future__ import annotations

import json
import logging
import re
import secrets
import time
from typing import Any

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response

from finpanel.core.errors import problem

SECRET_KEY_RE = re.compile(r"(password|secret|token|key|iban|pan|card|authorization|cookie)", re.I)
# Matches a "key=value" or "key: value" pair inside free text (e.g. an exception message),
# so a raw secret can't leak into logs or recorded job errors even when it isn't a
# structured log field.
#
# The match is anchored on the secret keyword itself (not on any leading identifier), so an
# unrelated label right before a secret pair - e.g. "RuntimeError: secret=abc" - can never
# consume the pair and hide it from a later match. The negative lookbehind stops the keyword
# from being read out of the middle of an unrelated word ("discard", "japan", "whiskey",
# "monkey" must stay untouched); the "(?:[A-Za-z0-9]{1,32}[-_]){0,4}" prefix allows
# underscore/hyphen-joined compound keys ("api_key", "x-api-key", "enable_banking_private_key")
# while bounding the backtracking to a constant amount of work per position - an *unbounded*
# "(?:[A-Za-z0-9]+[-_])*" here made a long hyphen/underscore-heavy non-matching string (e.g. a
# URL path or slug) quadratic, since every position retried every possible repeat count.
# The lookbehind only excludes a preceding letter/digit, not "-"/"_": excluding those too would
# also block the scanner from re-anchoring on a *later* segment of a compound key that has more
# than 4 leading segments (e.g. "very-long-very-long-very-long-api_key=..." has 7 segments
# before "key"), which must still redact via the last 4 segments ("long-api_key=").
# "s?" allows the plural ("tokens", "api_keys"); and the value consumes an auth-scheme word
# (Bearer/Basic) plus everything up to the next whitespace, so a whole bearer token or a value
# containing its own "=" (e.g. "token=a=b") is fully redacted rather than just its first
# fragment.
_SECRET_WORD_PATTERN = r"(?:password|passwd|secret|token|key|iban|pan|card|authorization|cookie)"  # noqa: S105
_KV_RE = re.compile(
    r"((?<![A-Za-z0-9])(?:[A-Za-z0-9]{1,32}[-_]){0,4}" + _SECRET_WORD_PATTERN + r"s?\s*[:=]\s*)"
    r"(?:(?:Bearer|Basic)\s+)?\S+",
    re.I,
)
IBAN_RE = re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b")
CARD_RE = re.compile(r"\b\d{13,19}\b")
REDACTED = "[REDACTED]"
_STANDARD = set(vars(logging.LogRecord("", 0, "", 0, "", None, None))) | {"message", "asctime"}


def redact_text(s: str) -> str:
    s = CARD_RE.sub(REDACTED, IBAN_RE.sub(REDACTED, s))
    return _KV_RE.sub(lambda m: m.group(1) + REDACTED, s)


class RedactionFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        record.msg = redact_text(str(record.msg))
        if record.args:
            # Only touch string args: other loggers (e.g. httpx's) format with typed
            # directives like %d, and stringifying every arg would break those.
            record.args = tuple(redact_text(a) if isinstance(a, str) else a for a in record.args)
        for k in list(vars(record)):
            if k in _STANDARD:
                continue
            if SECRET_KEY_RE.search(k):
                setattr(record, k, REDACTED)
            elif isinstance(getattr(record, k), str):
                setattr(record, k, redact_text(getattr(record, k)))
        return True


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        for k, v in vars(record).items():
            if k not in _STANDARD:
                payload[k] = v
        if record.exc_info:
            # RedactionFilter deliberately skips exc_info/exc_text (they aren't plain string
            # fields), so a secret in an exception's message - e.g. a raised
            # RuntimeError("token=abc") - would otherwise reach the log verbatim here.
            payload["exc"] = redact_text(self.formatException(record.exc_info))
        return json.dumps(payload, default=str)


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler()
    handler.setFormatter(JsonFormatter())
    handler.addFilter(RedactionFilter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(level.upper())
    logging.getLogger("uvicorn.access").disabled = True


access_log = logging.getLogger("finpanel.access")


_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")


class RequestIdMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        inbound = request.headers.get("X-Request-ID", "")
        # Reflected into a header, every problem body and every log line: accept only a
        # short, plain token so a client cannot bloat logs or confuse aggregation.
        rid = inbound if _REQUEST_ID.fullmatch(inbound) else secrets.token_hex(8)
        request.state.request_id = rid
        start = time.perf_counter()
        try:
            response = await call_next(request)
        except Exception:
            # Starlette hoists unhandled exceptions into ServerErrorMiddleware, which sits
            # outside every user middleware, so headers and the access log line would
            # otherwise be lost. Catch here instead so the 500 gets the same treatment as
            # any other response.
            access_log.exception(
                "unhandled error",
                extra={
                    "request_id": rid,
                    "method": request.method,
                    "path": request.url.path,
                    "status": 500,
                    "duration_ms": round((time.perf_counter() - start) * 1000, 1),
                    "user_id": getattr(request.state, "user_id", None),
                },
            )
            response = problem(500, "internal-error", "Internal server error", "", request)
            response.headers["X-Request-ID"] = rid
            return response
        response.headers["X-Request-ID"] = rid
        access_log.info(
            "request",
            extra={
                "request_id": rid,
                "method": request.method,
                "path": request.url.path,
                "status": response.status_code,
                "duration_ms": round((time.perf_counter() - start) * 1000, 1),
                "user_id": getattr(request.state, "user_id", None),
            },
        )
        return response
