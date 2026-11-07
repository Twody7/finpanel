"""A first sign-in: a new password (never the temporary one), then 2FA, both within
`FIRST_SIGN_IN_DAYS` of being added. Past that, sign-in says so, but only to someone who has
proved the password."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pyotp
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import create_user
from finpanel.modules.household.models import Household
from tests.conftest import PASSWORD, login, sign_in

TEMPORARY = "Temp-Passw0rd-42!"
CHOSEN = "N3w-Passw0rd!!"
PROBLEMS = "https://finpanel.dev/problems"


async def _alex(app: FastAPI, household: Household, **fields: Any) -> User:
    """A person added with a temporary password and no 2FA yet, then `fields` set."""
    async with app.state.session_factory() as s:
        u = await create_user(s, household.id, "alex", TEMPORARY)
        u.must_change_password = True
        u.sign_in_deadline = datetime.now(UTC) + timedelta(days=auth_service.FIRST_SIGN_IN_DAYS)
        for k, v in fields.items():
            setattr(u, k, v)
        await s.commit()
        await s.refresh(u)
        return u


async def _row(app: FastAPI, user_id: Any) -> User:
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        return u


async def _set(app: FastAPI, user_id: Any, **fields: Any) -> None:
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        for k, v in fields.items():
            setattr(u, k, v)
        await s.commit()


async def _audits(app: FastAPI, action: str) -> list[AuditLog]:
    async with app.state.session_factory() as s:
        return list((await s.execute(select(AuditLog).where(AuditLog.action == action))).scalars())


async def _change(c: httpx.AsyncClient, csrf: str, current: str, new: str) -> httpx.Response:
    return await c.post(
        "/api/v1/auth/password",
        json={"current_password": current, "new_password": new},
        headers={"X-CSRF-Token": csrf},
    )


def _problem(r: httpx.Response) -> str:
    return str(r.json()["type"])


async def test_first_sign_in_has_seven_days() -> None:
    assert auth_service.FIRST_SIGN_IN_DAYS == 7


async def test_a_temporary_password_is_replaced_from_the_limited_session(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    """2FA already on, so the new password alone finishes the sign-in."""
    await _set(
        app, user.id, must_change_password=True, password_hash=auth_service.hash_password(TEMPORARY)
    )
    csrf = await sign_in(app, client, user.id)
    assert (await client.get("/api/v1/accounts")).status_code == 403

    r = await _change(client, csrf, TEMPORARY, CHOSEN)
    assert r.status_code == 204, r.text
    assert (await _row(app, user.id)).must_change_password is False
    assert (await client.get("/api/v1/accounts")).status_code == 200

    fresh = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    assert (await login(app, fresh, user.id, CHOSEN)).status_code == 200
    await fresh.aclose()


async def test_the_new_password_must_differ_from_the_temporary_one(
    app: FastAPI, client: httpx.AsyncClient, household: Household
) -> None:
    alex = await _alex(app, household)
    csrf = await sign_in(app, client, alex.id)

    r = await _change(client, csrf, TEMPORARY, TEMPORARY)
    assert r.status_code == 400
    assert r.json()["detail"] == "Pick a password other than the temporary one."
    row = await _row(app, alex.id)
    assert row.must_change_password is True
    assert auth_service.verify_password(row.password_hash, TEMPORARY)


async def test_finishing_both_steps_clears_the_deadline_and_audits_it(
    app: FastAPI, client: httpx.AsyncClient, household: Household
) -> None:
    alex = await _alex(app, household, sign_in_deadline=datetime.now(UTC) + timedelta(days=6))
    csrf = await sign_in(app, client, alex.id)
    headers = {"X-CSRF-Token": csrf}

    assert (await _change(client, csrf, TEMPORARY, CHOSEN)).status_code == 204
    r = await client.get("/api/v1/accounts")
    assert r.status_code == 403 and _problem(r) == f"{PROBLEMS}/sign-in-unfinished"
    row = await _row(app, alex.id)
    assert row.must_change_password is False and row.sign_in_deadline is not None
    assert await _audits(app, "user.sign_in_completed") == []

    r = await client.post("/api/v1/auth/totp/enroll", headers=headers)
    assert r.status_code == 200
    secret = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    r = await client.post(
        "/api/v1/auth/totp/confirm", json={"code": pyotp.TOTP(secret).now()}, headers=headers
    )
    assert r.status_code == 200 and len(r.json()["recovery_codes"]) == 10

    assert (await client.get("/api/v1/accounts")).status_code == 200
    assert (await _row(app, alex.id)).sign_in_deadline is None
    done = await _audits(app, "user.sign_in_completed")
    assert len(done) == 1
    assert done[0].actor_user_id == alex.id and done[0].target_id == str(alex.id)
    assert len(await _audits(app, "totp.enabled")) == 1


async def test_an_unfinished_sign_in_past_its_deadline_is_refused(
    app: FastAPI, client: httpx.AsyncClient, household: Household
) -> None:
    alex = await _alex(
        app,
        household,
        must_change_password=False,
        sign_in_deadline=datetime.now(UTC) - timedelta(minutes=1),
    )
    r = await client.post("/api/v1/auth/login", json={"username": "alex", "password": TEMPORARY})
    assert r.status_code == 401 and _problem(r) == f"{PROBLEMS}/sign-in-expired"
    assert "finpanel_session" not in r.headers.get("set-cookie", "")

    # A wrong password learns nothing about the deadline: the plain failure, counted.
    r = await client.post("/api/v1/auth/login", json={"username": "alex", "password": "Wrong-1"})
    assert r.status_code == 401 and _problem(r) == f"{PROBLEMS}/unauthorized"
    assert (await _row(app, alex.id)).failed_login_count == 1

    # Nor does the right one while the account is locked.
    await _set(app, alex.id, locked_until=datetime.now(UTC) + timedelta(minutes=10))
    r = await client.post("/api/v1/auth/login", json={"username": "alex", "password": TEMPORARY})
    assert r.status_code == 401 and _problem(r) == f"{PROBLEMS}/unauthorized"


async def test_a_temporary_password_past_its_deadline_is_refused_even_with_2fa(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    await _set(
        app,
        user.id,
        must_change_password=True,
        sign_in_deadline=datetime.now(UTC) - timedelta(minutes=1),
    )
    r = await client.post("/api/v1/auth/login", json={"username": "dave", "password": PASSWORD})
    assert r.status_code == 401 and _problem(r) == f"{PROBLEMS}/sign-in-expired"
    assert "finpanel_preauth" not in r.headers.get("set-cookie", "")


async def test_a_finished_sign_in_ignores_a_past_deadline(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    await _set(app, user.id, sign_in_deadline=datetime.now(UTC) - timedelta(days=1))
    assert (await login(app, client, user.id)).status_code == 200
    assert (await client.get("/api/v1/accounts")).status_code == 200


async def test_an_open_limited_session_expires_with_its_deadline(
    app: FastAPI, client: httpx.AsyncClient, household: Household
) -> None:
    alex = await _alex(app, household)
    csrf = await sign_in(app, client, alex.id)
    assert (await client.get("/api/v1/auth/session")).status_code == 200

    await _set(app, alex.id, sign_in_deadline=datetime.now(UTC) - timedelta(minutes=1))
    for r in (
        await client.get("/api/v1/auth/session"),
        await client.get("/api/v1/accounts"),
        await _change(client, csrf, TEMPORARY, CHOSEN),
        await client.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf}),
    ):
        assert r.status_code == 401 and _problem(r) == f"{PROBLEMS}/sign-in-expired", r.text
    assert (await _row(app, alex.id)).must_change_password is True
