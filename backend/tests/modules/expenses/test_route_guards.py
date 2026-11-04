"""Every expenses route needs a session; every non-GET one also needs the CSRF header."""

from __future__ import annotations

import re
import uuid

import httpx
from fastapi import FastAPI

PREFIXES = ("/transactions", "/rules", "/expenses")
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


def _routes(app: FastAPI) -> list[tuple[str, str]]:
    # FastAPI keeps included routers lazy, so read the routes from the OpenAPI document
    # (paths there are relative to the /api/v1 server URL).
    out = []
    declared: set[tuple[str, str]] = set()
    for raw, item in app.openapi()["paths"].items():
        if raw.startswith(PREFIXES):
            path = "/api/v1" + re.sub(r"\{[^}]+\}", str(uuid.uuid4()), raw)
            out.extend((m.upper(), path) for m in item if m in HTTP_METHODS)
            declared.update((m.upper(), raw) for m in item if m in HTTP_METHODS)
    assert out, "no expenses routes found"
    for expected in ("/import/preview", "/import"):
        assert any(expected in path for _, path in out), expected
    # Entries added by hand: add, edit, delete and undo a delete.
    for route in (
        ("POST", "/transactions"),
        ("PATCH", "/transactions/{transaction_id}"),
        ("DELETE", "/transactions/{transaction_id}"),
        ("POST", "/transactions/undelete"),
        # Bills added by hand, before any payment is seen.
        ("GET", "/rules/bills"),
        ("POST", "/rules/bills"),
        ("PATCH", "/rules/bills/{bill_id}"),
        # Linking a bill to its payment, and the payments it may link to.
        ("GET", "/rules/bills/{bill_id}/candidates"),
        ("POST", "/rules/bills/{bill_id}/link"),
        ("POST", "/rules/bills/unlink"),
        # In-app web results for one entry (Brave Search).
        ("GET", "/transactions/{transaction_id}/web-search"),
    ):
        assert route in declared, route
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
