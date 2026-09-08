from __future__ import annotations

import ipaddress
import time
from collections.abc import Callable

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from finpanel.core.errors import problem

CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
)
PERMISSIONS = "camera=(), microphone=(), geolocation=(), payment=(), usb=()"


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        response = await call_next(request)
        h = response.headers
        h["Content-Security-Policy"] = CSP
        h["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        h["X-Content-Type-Options"] = "nosniff"
        h["Referrer-Policy"] = "no-referrer"
        h["Permissions-Policy"] = PERMISSIONS
        h["Cache-Control"] = "no-store"
        return response


class RateLimiter:
    """Fixed-window counter per key; single-process by design (one api container)."""

    def __init__(self, limit: int, window_s: int = 60) -> None:
        self.limit, self.window = limit, window_s
        self._hits: dict[str, tuple[int, float]] = {}

    def allow(self, key: str) -> tuple[bool, int]:
        now = time.monotonic()
        count, start = self._hits.get(key, (0, now))
        if now - start >= self.window:
            count, start = 0, now
        count += 1
        self._hits[key] = (count, start)
        if len(self._hits) > 10_000:
            self._hits = {k: v for k, v in self._hits.items() if now - v[1] < self.window}
        return count <= self.limit, int(self.window - (now - start)) + 1


Rule = tuple[Callable[[Request], bool], Callable[[Request], str], RateLimiter]


class RateLimitMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: ASGIApp, rules: list[Rule]) -> None:
        super().__init__(app)
        self.rules = rules

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        for matches, key_of, limiter in self.rules:
            if matches(request):
                ok, retry = limiter.allow(key_of(request))
                if not ok:
                    return problem(
                        429,
                        "rate-limited",
                        "Too many requests",
                        "Slow down",
                        request,
                        {"Retry-After": str(retry)},
                    )
        return await call_next(request)


def client_ip(request: Request) -> str | None:
    """The request's real client address, or None when it can't be determined safely.

    `X-Forwarded-For` is set by nginx as `$proxy_add_x_forwarded_for`, which *appends* to
    whatever the client already sent - so its first hop is attacker-controlled and must
    never be trusted for rate-limit keys or audit trails. `X-Real-IP` is set by nginx from
    `$remote_addr` (`proxy_set_header` overwrites any client-supplied value), so it can be
    trusted; fall back to the ASGI-reported client address when it's absent or malformed,
    and to None (never a client-controlled string) when neither is a valid address.
    """
    real_ip = request.headers.get("X-Real-IP")
    if real_ip:
        try:
            return str(ipaddress.ip_address(real_ip.strip()))
        except ValueError:
            pass
    if request.client:
        try:
            return str(ipaddress.ip_address(request.client.host))
        except ValueError:
            pass
    return None


def by_session_or_ip(request: Request) -> str:
    return request.cookies.get("finpanel_session") or client_ip(request) or "unknown"
