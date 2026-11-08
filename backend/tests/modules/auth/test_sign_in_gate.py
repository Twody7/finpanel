"""A session opens fully only for a person with 2FA and no temporary password left to replace.
Anyone else's session reaches who they are, their password, 2FA enrolment and sign-out only:
every other route refuses it, on the server, whatever the page asks for."""

from __future__ import annotations

import re

import httpx
import pytest
from fastapi import FastAPI

from finpanel.core.config import reset_settings_cache
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import create_user
from finpanel.modules.household.models import Household
from tests.conftest import PASSWORD, sign_in

UNFINISHED = "sign-in-unfinished"
FIXED_UUID = "00000000-0000-7000-8000-00000000abcd"
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}
# CLAUDE.md's routes that need no session at all.
PUBLIC = {
    "/health",
    "/ready",
    "/setup/status",
    "/setup/bootstrap",
    "/setup/restore",
    "/auth/login",
    "/auth/totp",
    "/banking/callback",
}
# What a limited session may do: read who it is, change its password, enrol 2FA, sign out.
ALLOWED = {
    ("GET", "/auth/session"),
    ("POST", "/auth/password"),
    ("POST", "/auth/totp/enroll"),
    ("POST", "/auth/totp/confirm"),
    ("POST", "/auth/logout"),
}


@pytest.fixture(autouse=True)
def _no_api_limit(_env: None, monkeypatch: pytest.MonkeyPatch) -> None:
    """The sweep calls every route once from one client: more than the catch-all limit a
    minute once enough routes exist."""
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_API_PER_MINUTE", "100000")
    reset_settings_cache()


async def _person_without_2fa(app: FastAPI, household: Household) -> User:
    async with app.state.session_factory() as s:
        u = await create_user(s, household.id, "alex", PASSWORD)
        await s.commit()
        await s.refresh(u)
        return u


def _is_unfinished(r: httpx.Response) -> bool:
    return r.status_code == 403 and r.json()["type"].endswith("/" + UNFINISHED)


def _filled(path: str, params: dict[str, str]) -> str:
    def fill(m: re.Match[str]) -> str:
        return FIXED_UUID if params.get(m.group(1)) == "uuid" else "x"

    return "/api/v1" + re.sub(r"\{([^}]+)\}", fill, path)


def _routes(app: FastAPI) -> list[tuple[str, str, str]]:
    """(method, OpenAPI path, path to call) for every route. FastAPI keeps included routers
    lazy, so they're read from the OpenAPI document (paths relative to /api/v1)."""
    out = []
    for path, item in app.openapi()["paths"].items():
        for method, op in item.items():
            if method not in HTTP_METHODS:
                continue
            params = {
                p["name"]: p.get("schema", {}).get("format", "")
                for p in op.get("parameters", [])
                if p["in"] == "path"
            }
            out.append((method.upper(), path, _filled(path, params)))
    return out


async def test_a_person_without_2fa_gets_a_limited_session(
    app: FastAPI, client: httpx.AsyncClient, household: Household
) -> None:
    alex = await _person_without_2fa(app, household)
    r = await client.post(
        "/api/v1/auth/login", json={"username": alex.username, "password": PASSWORD}
    )
    assert r.status_code == 200 and r.json() == {"status": "ok"}

    r = await client.get("/api/v1/auth/session")
    assert r.status_code == 200
    me = r.json()["user"]
    assert me["totp_enabled"] is False and me["must_change_password"] is False

    assert _is_unfinished(await client.get("/api/v1/accounts"))


async def test_a_temporary_password_limits_the_session(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    async with app.state.session_factory() as s:
        row = await s.get(User, user.id)
        assert row is not None and row.totp_enabled
        row.must_change_password = True
        await s.commit()
    await sign_in(app, client, user.id)

    r = await client.get("/api/v1/auth/session")
    assert r.status_code == 200 and r.json()["user"]["must_change_password"] is True
    assert _is_unfinished(await client.get("/api/v1/accounts"))


async def test_the_limited_session_reaches_only_its_five_routes(
    app: FastAPI, client: httpx.AsyncClient, household: Household
) -> None:
    alex = await _person_without_2fa(app, household)
    csrf = await sign_in(app, client, alex.id)
    headers = {"X-CSRF-Token": csrf}
    routes = _routes(app)
    gated = [(m, p, url) for m, p, url in routes if p not in PUBLIC and (m, p) not in ALLOWED]
    assert ALLOWED <= {(m, p) for m, p, _ in routes}
    assert ("POST", "/backup/restore") in {(m, p) for m, p, _ in gated}
    assert len(gated) > 100

    for method, _path, url in gated:
        r = await client.request(method, url, json={}, headers=headers)
        assert _is_unfinished(r), (method, url, r.status_code, r.text[:200])

    # The five it keeps answer it (a body they can't use is a 422, not the gate); sign-out last.
    for method, path in sorted(ALLOWED, key=lambda a: a[1] == "/auth/logout"):
        r = await client.request(method, "/api/v1" + path, json={}, headers=headers)
        assert not _is_unfinished(r) and r.status_code < 500, (method, path, r.status_code)
    assert (await client.get("/api/v1/auth/session")).status_code == 401


async def test_a_finished_person_reaches_everything(logged_in: httpx.AsyncClient) -> None:
    assert (await logged_in.get("/api/v1/accounts")).status_code == 200
    me = (await logged_in.get("/api/v1/auth/session")).json()["user"]
    assert me["totp_enabled"] is True and me["must_change_password"] is False
