import time

import httpx
import pyotp
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.auth.models import User
from tests.conftest import enable_totp


@pytest.fixture
def user(user_without_2fa: User) -> User:
    """These tests set 2FA up themselves."""
    return user_without_2fa


async def _csrf(c: httpx.AsyncClient) -> str:
    return (await c.get("/api/v1/auth/session")).json()["csrf_token"]


async def test_enrol_confirm_and_login_with_totp(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    csrf = await _csrf(logged_in)
    r = await logged_in.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 200
    uri = r.json()["otpauth_uri"]
    parsed = pyotp.parse_uri(uri)
    secret = parsed.secret
    assert "issuer=finpanel" in uri and parsed.name == user.username
    # wrong code does not enable
    bad = await logged_in.post(
        "/api/v1/auth/totp/confirm", json={"code": "000000"}, headers={"X-CSRF-Token": csrf}
    )
    assert bad.status_code == 400
    good = await logged_in.post(
        "/api/v1/auth/totp/confirm",
        json={"code": pyotp.TOTP(secret).now()},
        headers={"X-CSRF-Token": csrf},
    )
    assert good.status_code == 200
    codes = good.json()["recovery_codes"]
    assert len(codes) == 10 and all(len(c) == 14 for c in codes)
    # secret stored encrypted, not in plaintext
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.totp_enabled and secret.encode() not in (row.totp_secret_encrypted or b"")
        # recovery codes are hashed with the project's mandated Argon2id parameters
        assert any("m=65536,t=3,p=1" in h for h in row.recovery_codes_hash)

    # new login now requires TOTP
    fresh = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    r = await fresh.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    assert r.json() == {"status": "totp_required"}
    assert (await fresh.get("/api/v1/auth/session")).status_code == 401
    r = await fresh.post("/api/v1/auth/totp", json={"code": "123456"})
    assert r.status_code == 401
    # the pre-auth cookie is deleted on failure too, not just on success
    set_cookie = r.headers.get("set-cookie", "")
    assert "finpanel_preauth=" in set_cookie and "Max-Age=0" in set_cookie
    # pre-auth cookie was consumed by the failed attempt; log in again
    await fresh.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    # The confirmation code's counter was already accepted and persisted, so a code from
    # the *same* 30s window (the common case, given how fast this test runs) would be
    # rejected as a replay. Step forward a whole time-step so the counter is strictly
    # greater than the one accepted at confirmation; `verify()`'s +/-1 window accepts it.
    login_code = pyotp.TOTP(secret).at(int(time.time()) + 30)
    r = await fresh.post("/api/v1/auth/totp", json={"code": login_code})
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    assert (await fresh.get("/api/v1/auth/session")).status_code == 200

    # replay of the same code is rejected
    replay = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    )
    await replay.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    r = await replay.post("/api/v1/auth/totp", json={"code": login_code})
    assert r.status_code == 401

    # recovery code works exactly once
    rc = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await rc.post("/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"})
    assert (await rc.post("/api/v1/auth/totp", json={"code": codes[0]})).status_code == 200
    rc2 = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await rc2.post("/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"})
    assert (await rc2.post("/api/v1/auth/totp", json={"code": codes[0]})).status_code == 401
    for c in (fresh, replay, rc, rc2):
        await c.aclose()


async def test_totp_login_rejects_the_confirmation_code(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    """The code accepted at /totp/confirm is a valid TOTP an observer could try to replay
    as the first login code; it must be rejected just like any other reused counter."""
    csrf = await _csrf(logged_in)
    r = await logged_in.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf})
    secret = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    confirm_code = pyotp.TOTP(secret).now()
    good = await logged_in.post(
        "/api/v1/auth/totp/confirm",
        json={"code": confirm_code},
        headers={"X-CSRF-Token": csrf},
    )
    assert good.status_code == 200

    fresh = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await fresh.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    r = await fresh.post("/api/v1/auth/totp", json={"code": confirm_code})
    assert r.status_code == 401
    await fresh.aclose()


async def test_reenroll_when_already_enabled_conflicts(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    csrf = await _csrf(logged_in)
    r = await logged_in.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf})
    secret = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    confirm = await logged_in.post(
        "/api/v1/auth/totp/confirm",
        json={"code": pyotp.TOTP(secret).now()},
        headers={"X-CSRF-Token": csrf},
    )
    assert confirm.status_code == 200

    again = await logged_in.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf})
    assert again.status_code == 409

    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.totp_enabled

    # the original secret still works for login: enrolment changed nothing
    fresh = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await fresh.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    login_code = pyotp.TOTP(secret).at(int(time.time()) + 30)
    r = await fresh.post("/api/v1/auth/totp", json={"code": login_code})
    assert r.status_code == 200
    await fresh.aclose()


async def test_disable_requires_password(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    await enable_totp(app, user.id)
    csrf = await _csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/auth/totp/disable",
        json={"password": "wrong"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 400
