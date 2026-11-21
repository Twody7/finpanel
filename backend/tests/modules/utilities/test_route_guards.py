"""The utilities routes need a session."""

from __future__ import annotations

import httpx


async def test_year_requires_a_session(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/utilities")
    assert r.status_code == 401
