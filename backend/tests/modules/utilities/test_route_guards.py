"""The utilities routes need a session."""

from __future__ import annotations

import httpx


async def test_year_requires_a_session(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/utilities")
    assert r.status_code == 401


async def test_put_requires_a_session(client: httpx.AsyncClient) -> None:
    r = await client.put(
        "/api/v1/utilities/00000000-0000-0000-0000-000000000000/months/2026-03",
        json={"consumption": "1"},
    )
    assert r.status_code == 401


async def test_put_requires_csrf(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.put(
        "/api/v1/utilities/00000000-0000-0000-0000-000000000000/months/2026-03",
        json={"consumption": "1"},
    )
    assert r.status_code == 403


async def test_import_routes_need_a_session(client: httpx.AsyncClient) -> None:
    r = await client.post(
        "/api/v1/utilities/import/preview", files={"file": ("a.csv", b"a", "text/csv")}
    )
    assert r.status_code == 401
    r = await client.post("/api/v1/utilities/import/commit", json={})
    assert r.status_code == 401


async def test_import_routes_need_csrf(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.post(
        "/api/v1/utilities/import/preview", files={"file": ("a.csv", b"a", "text/csv")}
    )
    assert r.status_code == 403
    r = await logged_in.post("/api/v1/utilities/import/commit", json={})
    assert r.status_code == 403
