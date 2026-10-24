from __future__ import annotations

import ipaddress
import time
from collections.abc import Callable

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from finpanel.core.errors import problem

# Kept in step with deploy/nginx/security-headers.inc, which serves the same policy for the
# SPA; a test compares the two so they cannot drift.
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
    "connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; "
    "base-uri 'none'; form-action 'self'"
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
        h["Cross-Origin-Opener-Policy"] = "same-origin"
        h["Cross-Origin-Resource-Policy"] = "same-origin"
        # Nothing is cached unless its route says how (only a listing's logo does, `private`).
        h.setdefault("Cache-Control", "no-store")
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
    trusted. uvicorn runs without `--proxy-headers`, so the ASGI client address is the TCP
    peer and cannot be forged either; it is the fallback when `X-Real-IP` is absent - except
    when a forwarding header arrived without it, which means the request skipped the
    bundled nginx: then nothing is trustworthy and None is returned (never a
    client-controlled string), so such requests share one rate-limit bucket instead of
    minting a fresh one per forged header.
    """
    real_ip = request.headers.get("X-Real-IP")
    if real_ip:
        try:
            return str(ipaddress.ip_address(real_ip.strip()))
        except ValueError:
            pass
    if "X-Forwarded-For" in request.headers or "Forwarded" in request.headers:
        return None
    if request.client:
        try:
            return str(ipaddress.ip_address(request.client.host))
        except ValueError:
            pass
    return None


def by_client_ip(request: Request) -> str:
    """Key for the catch-all limit. The session cookie is deliberately not used: before it is
    validated it is an attacker-chosen string, so keying on it would hand out a fresh bucket
    per request."""
    return client_ip(request) or "unknown"
