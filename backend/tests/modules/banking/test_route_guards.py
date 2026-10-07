"""Every accounts and banking route needs a session; every non-GET one also needs CSRF.

The public `/banking/callback` is left out of the schema, so it is not listed here.
"""

from __future__ import annotations

import re
import uuid

import httpx
from fastapi import FastAPI

PREFIXES = ("/accounts", "/banking")
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


def _routes(app: FastAPI) -> list[tuple[str, str]]:
    # FastAPI keeps included routers lazy, so read the routes from the OpenAPI document
    # (paths there are relative to the /api/v1 server URL).
    out = []
    for raw, item in app.openapi()["paths"].items():
        if raw.startswith(PREFIXES):
            path = "/api/v1" + re.sub(r"\{[^}]+\}", str(uuid.uuid4()), raw)
            out.extend((m.upper(), path) for m in item if m in HTTP_METHODS)
    assert out, "no accounts or banking routes found"
    assert any(m == "DELETE" and "/accounts/" in p for m, p in out)
    assert any(p.endswith("/deletion") for _, p in out)
    assert any(p.endswith("/archive") for _, p in out)
    return out


async def test_every_route_requires_a_session(app: FastAPI, client: httpx.AsyncClient) -> None:
    for method, path in _routes(app):
        r = await client.request(method, path)
        assert r.status_code == 401, (method, path, r.status_code)


async def test_every_mutating_route_requires_csrf(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    for method, path in _routes(app):
        if method in ("GET", "HEAD"):
            continue
        r = await logged_in.request(method, path)
        assert r.status_code == 403, (method, path, r.status_code)
