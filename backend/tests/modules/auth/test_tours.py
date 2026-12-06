"""Guided tours are remembered per person: the ids they have seen, in the order seen, and
whether they turned tours off. Only a finished sign-in reaches the routes."""

from __future__ import annotations

from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import create_user
from finpanel.modules.auth.tours import mark_seen, tours_of
from finpanel.modules.household.models import Household
from tests.conftest import PASSWORD, enable_totp, sign_in

TOURS = "/api/v1/auth/tours"


@pytest.fixture
async def csrf(app: FastAPI, client: httpx.AsyncClient, user: User) -> dict[str, str]:
    """`client` signed in as dave (2FA on); the headers his writes carry."""
    return {"X-CSRF-Token": await sign_in(app, client, user.id)}


async def _tours(client: httpx.AsyncClient) -> Any:
    r = await client.get("/api/v1/auth/session")
    assert r.status_code == 200
    return r.json()["user"]["tours"]


async def test_session_carries_tours_for_a_new_user(
    client: httpx.AsyncClient, csrf: dict[str, str]
) -> None:
    assert await _tours(client) == {"seen": [], "off": False}


async def test_mark_seen_is_idempotent_and_ordered(
    client: httpx.AsyncClient, csrf: dict[str, str]
) -> None:
    for tour in ("welcome", "expenses", "welcome"):
        r = await client.put(f"{TOURS}/{tour}", headers=csrf)
        assert r.status_code == 200, r.text
    assert r.json() == {"seen": ["welcome", "expenses"], "off": False}
    assert await _tours(client) == {"seen": ["welcome", "expenses"], "off": False}


async def test_unknown_tour_is_422(client: httpx.AsyncClient, csrf: dict[str, str]) -> None:
    assert (await client.put(f"{TOURS}/nope", headers=csrf)).status_code == 422


async def test_off_round_trips(client: httpx.AsyncClient, csrf: dict[str, str]) -> None:
    await client.put(f"{TOURS}/welcome", headers=csrf)
    r = await client.put(TOURS, json={"off": True}, headers=csrf)
    assert r.status_code == 200 and r.json() == {"seen": ["welcome"], "off": True}
    r = await client.put(TOURS, json={"off": False}, headers=csrf)
    assert r.json() == {"seen": ["welcome"], "off": False}
    assert await _tours(client) == {"seen": ["welcome"], "off": False}


async def test_tours_need_csrf_and_a_session(
    client: httpx.AsyncClient, csrf: dict[str, str]
) -> None:
    assert (await client.put(f"{TOURS}/welcome")).status_code == 403
    assert (await client.put(TOURS, json={"off": True})).status_code == 403
    assert (await _tours(client)) == {"seen": [], "off": False}


async def test_signed_out_is_401(app: FastAPI, client: httpx.AsyncClient) -> None:
    assert (await client.put(f"{TOURS}/welcome")).status_code == 401
    assert (await client.put(TOURS, json={"off": True})).status_code == 401


async def test_tours_are_per_person(
    app: FastAPI,
    client: httpx.AsyncClient,
    csrf: dict[str, str],
    household: Household,
) -> None:
    await client.put(f"{TOURS}/welcome", headers=csrf)
    async with app.state.session_factory() as s:
        sam = await create_user(s, household.id, "sam", PASSWORD)
        await s.commit()
    await enable_totp(app, sam.id)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as other:
        await sign_in(app, other, sam.id)
        assert await _tours(other) == {"seen": [], "off": False}
    assert await _tours(client) == {"seen": ["welcome"], "off": False}


async def test_unfinished_sign_in_cannot_mark(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    async with app.state.session_factory() as s:
        row = await s.get(User, user.id)
        assert row is not None
        row.must_change_password = True
        await s.commit()
    headers = {"X-CSRF-Token": await sign_in(app, client, user.id)}
    assert (await client.put(f"{TOURS}/welcome", headers=headers)).status_code == 403
    assert (await client.put(TOURS, json={"off": True}, headers=headers)).status_code == 403


def test_tours_of_drops_unknown_ids_and_reads_empty_as_nothing_seen() -> None:
    assert tours_of(User(tours={})).model_dump() == {"seen": [], "off": False}
    stored = {"seen": ["welcome", "gone", "welcome", "plan"], "off": True}
    assert tours_of(User(tours=stored)).model_dump() == {"seen": ["welcome", "plan"], "off": True}


async def test_a_stale_session_does_not_overwrite_another_tabs_tour(
    app: FastAPI, user: User
) -> None:
    async with app.state.session_factory() as b, app.state.session_factory() as a:
        stale = await b.get(User, user.id)  # what `current_user` does first
        assert stale is not None and stale.tours == {}
        await mark_seen(a, user.id, "welcome")
        await a.commit()
        out = await mark_seen(b, user.id, "expenses")
        await b.commit()
    assert out.seen == ["welcome", "expenses"]
    async with app.state.session_factory() as s:
        row = await s.get(User, user.id)
        assert row is not None and row.tours["seen"] == ["welcome", "expenses"]
