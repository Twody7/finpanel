"""Every investments route needs a session; every non-GET one also needs the CSRF header."""

from __future__ import annotations

import re
import uuid

import httpx
from fastapi import FastAPI

from finpanel.modules.auth.models import User
from tests.conftest import PASSWORD

PREFIXES = ("/investments",)
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


def _routes(app: FastAPI) -> list[tuple[str, str]]:
    # FastAPI keeps included routers lazy, so read the routes from the OpenAPI document
    # (paths there are relative to the /api/v1 server URL).
    out = []
    for raw, item in app.openapi()["paths"].items():
        if raw.startswith(PREFIXES):
            path = "/api/v1" + re.sub(r"\{[^}]+\}", str(uuid.uuid4()), raw)
            out.extend((m.upper(), path) for m in item if m in HTTP_METHODS)
    assert out, "no investments routes found"
    assert any(path.endswith("/investments/overview") for _, path in out)
    assert any(m == "GET" and path.endswith("/investments/value-history") for m, path in out)
    assert any(m == "POST" and path.endswith("/investments/entries") for m, path in out)
    assert any(m == "POST" and path.endswith("/investments/prices/refresh") for m, path in out)
    return out


async def test_every_investments_route_needs_a_session_and_writes_need_csrf(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    routes = _routes(app)
    for method, path in routes:
        r = await client.request(method, path)
        assert r.status_code == 401, (method, path, r.status_code)

    r = await client.post(
        "/api/v1/auth/login", json={"username": user.username, "password": PASSWORD}
    )
    assert r.status_code == 200
    for method, path in routes:
        if method in ("GET", "HEAD"):
            continue
        r = await client.request(method, path)
        assert r.status_code == 403, (method, path, r.status_code)
