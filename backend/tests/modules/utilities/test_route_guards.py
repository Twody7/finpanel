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
