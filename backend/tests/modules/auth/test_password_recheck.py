"""Where finpanel asks a signed-in person for their password again (changing it, setting up
2FA again, the Household card's people), a wrong one counts toward the sign-in lock, and a
lock refuses even the right one. Replacing 2FA signs out every other session, and both it and
a password change end every 2FA step still open."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pyotp
import pytest
from fastapi import FastAPI

from finpanel.modules.auth.models import User
from tests.conftest import PASSWORD, sign_in, totp_code

PROBLEMS = "https://finpanel.dev/problems"
NEW = "N3w-Passw0rd!!"


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")


@pytest.fixture
async def other(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    async with _client(app) as c:
        yield c


async def _row(app: FastAPI, user: User) -> User:
    async with app.state.session_factory() as s:
        u = await s.get(User, user.id)
        assert u is not None
        return u


async def _change(c: httpx.AsyncClient, csrf: str, current: str) -> httpx.Response:
    return await c.post(
        "/api/v1/auth/password",
        json={"current_password": current, "new_password": NEW},
        headers={"X-CSRF-Token": csrf},
    )


async def test_wrong_current_passwords_lock_the_account(
    app: FastAPI, client: httpx.AsyncClient, other: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    for _ in range(5):
        r = await _change(client, csrf, "Wrong-passw0rd!")
        assert r.status_code in (400, 423), r.text
    row = await _row(app, user)
    assert row.failed_login_count == 5 and row.locked_until is not None
    # Locked: even the right password is refused here, and at sign-in.
    r = await _change(client, csrf, PASSWORD)
    assert r.status_code == 423 and r.json()["type"] == f"{PROBLEMS}/account-locked"
    login = await other.post("/api/v1/auth/login", json={"username": "dave", "password": PASSWORD})
    assert login.status_code == 401
    # The session itself carries on: the lock is about the password, not this browser.
    assert (await client.get("/api/v1/auth/session")).status_code == 200


async def test_a_wrong_password_to_set_up_2fa_again_counts(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    r = await client.post(
        "/api/v1/auth/totp/enroll",
        json={"password": "Wrong-passw0rd!"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 403
    assert (await _row(app, user)).failed_login_count == 1


async def test_a_locked_account_cant_add_a_person(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    async with app.state.session_factory() as s:
        u = await s.get(User, user.id)
        assert u is not None
        u.failed_login_count = 5
        u.locked_until = datetime.now(UTC) + timedelta(minutes=15)
        await s.commit()
    r = await client.post(
        "/api/v1/auth/people",
        json={"username": "alex", "password": PASSWORD},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 423


async def test_replacing_2fa_signs_out_every_other_session(
    app: FastAPI, client: httpx.AsyncClient, other: httpx.AsyncClient, user: User
) -> None:
    """Set up again because a phone was lost: whoever opened a session with it is out."""
    await sign_in(app, other, user.id)
    csrf = await sign_in(app, client, user.id)
    r = await client.post(
        "/api/v1/auth/totp/enroll", json={"password": PASSWORD}, headers={"X-CSRF-Token": csrf}
    )
    secret = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    r = await client.post(
        "/api/v1/auth/totp/confirm",
        json={"code": pyotp.TOTP(secret).now()},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 200
    assert (await client.get("/api/v1/auth/session")).status_code == 200
    assert (await other.get("/api/v1/auth/session")).status_code == 401


async def test_replacing_2fa_ends_an_open_code_step(
    app: FastAPI, client: httpx.AsyncClient, other: httpx.AsyncClient, user: User
) -> None:
    r = await other.post("/api/v1/auth/login", json={"username": "dave", "password": PASSWORD})
    assert r.json() == {"status": "totp_required"}
    csrf = await sign_in(app, client, user.id)
    r = await client.post(
        "/api/v1/auth/totp/enroll", json={"password": PASSWORD}, headers={"X-CSRF-Token": csrf}
    )
    secret = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    code = pyotp.TOTP(secret).now()
    r = await client.post(
        "/api/v1/auth/totp/confirm", json={"code": code}, headers={"X-CSRF-Token": csrf}
    )
    assert r.status_code == 200
    next_code = pyotp.TOTP(secret).at(datetime.now(UTC).timestamp() + 30)
    r = await other.post("/api/v1/auth/totp", json={"code": next_code})
    assert r.status_code == 401 and r.json()["type"] == f"{PROBLEMS}/totp-expired"


async def test_a_password_change_ends_an_open_code_step(
    app: FastAPI, client: httpx.AsyncClient, other: httpx.AsyncClient, user: User
) -> None:
    """Someone who proved the old password just before the change can't finish with a code."""
    r = await other.post("/api/v1/auth/login", json={"username": "dave", "password": PASSWORD})
    assert r.json() == {"status": "totp_required"}
    csrf = await sign_in(app, client, user.id)
    assert (await _change(client, csrf, PASSWORD)).status_code == 204
    r = await other.post("/api/v1/auth/totp", json={"code": await totp_code(app, user.id)})
    assert r.status_code == 401 and r.json()["type"] == f"{PROBLEMS}/totp-expired"
