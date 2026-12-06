"""Which Host names the API answers for (INF-2).

DNS rebinding needs a name in public DNS: a page on the attacker's own domain re-resolves it
to a loopback-bound finpanel, then reads its answers as same-origin and may forge
X-Forwarded-For through a trusted gateway. Such a request carries the attacker's name in its
Host header, so the check refuses dotted public names other than finpanel's own, and keeps
every name no attacker can put in public DNS:

- FINPANEL_PUBLIC_URL's host (nginx forwards `$host`, the name without its port, so the name
  alone is compared, never the port);
- IP addresses (127.0.0.1:8000 is the image's healthcheck; a proxy that forwards its upstream
  address, or a visit by LAN address);
- names without a dot (localhost, a Docker service name, a MagicDNS short name) and names
  under the local-only suffixes below (`finpanel.localhost`, `nas.local`, `home.arpa`...);
- the extra names FINPANEL_ALLOWED_HOSTS lists (a LAN name under a real TLD such as
  `nas.fritz.box`, a second proxy's name).

An international FINPANEL_PUBLIC_URL is compared in its punycode form, as browsers send it.

A refused name gets 421 before rate limits, sessions or routes see the request. `/health`
and `/ready` answer under any name: they carry nothing.
"""

from __future__ import annotations

import ipaddress
from urllib.parse import urlsplit

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp

from finpanel.core.errors import problem

ANY_HOST_PATHS = frozenset({"/api/v1/health", "/api/v1/ready"})
# Special-use or private suffixes no public DNS answers for (RFC 6761, 6762, 8375; .internal
# is reserved for private use, .lan is a common router default).
LOCAL_SUFFIXES = (".localhost", ".local", ".internal", ".home.arpa", ".lan")


def host_name(header: str) -> str:
    """A Host header's name: lower case, without its port or a trailing dot."""
    value = header.strip().lower()
    if value.startswith("["):
        end = value.find("]")
        return value[1:end] if end > 0 else ""
    return value.split(":", 1)[0].rstrip(".")


def _ascii(name: str) -> str:
    """A name as a browser sends it in Host: an international one in its punycode form."""
    name = name.strip().rstrip(".").lower()
    try:
        return name.encode("idna").decode("ascii")
    except UnicodeError:
        return name


def public_host(public_url: str) -> str:
    return _ascii(urlsplit(public_url).hostname or "")


def parse_allowed_hosts(value: str) -> frozenset[str]:
    """FINPANEL_ALLOWED_HOSTS: extra names, comma-separated (a port is ignored)."""
    names = (host_name(part) for part in value.split(","))
    return frozenset(_ascii(n) for n in names if n)


def _is_ip(name: str) -> bool:
    try:
        ipaddress.ip_address(name)
    except ValueError:
        return False
    return True


def host_allowed(name: str, public: str, extra: frozenset[str] = frozenset()) -> bool:
    if not name:
        return False
    if name == public or name in extra or _is_ip(name):
        return True
    if "." not in name:
        # A single label: never a public DNS name (and never `_`, nginx's empty server name).
        return name.replace("-", "").isalnum()
    return name.endswith(LOCAL_SUFFIXES)


class HostCheckMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: ASGIApp, public_url: str, allowed_hosts: str = "") -> None:
        super().__init__(app)
        self.public = public_host(public_url)
        self.extra = parse_allowed_hosts(allowed_hosts)

    async def dispatch(self, request: Request, call_next: RequestResponseEndpoint) -> Response:
        if request.url.path not in ANY_HOST_PATHS:
            name = host_name(request.headers.get("host", ""))
            if not host_allowed(name, self.public, self.extra):
                return problem(
                    421,
                    "misdirected",
                    "Unknown host",
                    "finpanel answers only at the address set in FINPANEL_PUBLIC_URL",
                    request,
                )
        return await call_next(request)
