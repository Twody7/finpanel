import time

import httpx
import pyotp
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.auth.models import User
from tests.conftest import PASSWORD, TOTP_SECRET, enable_totp, totp_code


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


async def _fresh_sign_in(app: FastAPI, user: User, secret: str) -> httpx.Response:
    """Password then the next code from `secret`, from a client of its own."""
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as c:
        r = await c.post(
            "/api/v1/auth/login", json={"username": user.username, "password": PASSWORD}
        )
        assert r.json() == {"status": "totp_required"}
        return await c.post(
            "/api/v1/auth/totp", json={"code": await totp_code(app, user.id, secret)}
        )


async def test_enrolling_again_keeps_the_old_2fa_until_confirmed(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    await enable_totp(app, user.id)
    csrf = await _csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/auth/totp/enroll", json={"password": PASSWORD}, headers={"X-CSRF-Token": csrf}
    )
    assert r.status_code == 200
    new = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    assert new != TOTP_SECRET

    # Not confirmed yet: the old 2FA still signs in, the new one doesn't.
    assert (await _fresh_sign_in(app, user, TOTP_SECRET)).status_code == 200
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.totp_enabled and row.totp_pending_secret_encrypted is not None
        assert new.encode() not in row.totp_pending_secret_encrypted

    r = await logged_in.post(
        "/api/v1/auth/totp/confirm",
        json={"code": pyotp.TOTP(new).now()},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 200 and len(r.json()["recovery_codes"]) == 10
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.totp_enabled and row.totp_pending_secret_encrypted is None
        actions = list(
            (
                await s.execute(select(AuditLog.action).where(AuditLog.action.like("totp.%")))
            ).scalars()
        )
    assert actions == ["totp.replaced"]

    assert (await _fresh_sign_in(app, user, TOTP_SECRET)).status_code == 401
    assert (await _fresh_sign_in(app, user, new)).status_code == 200


async def test_enrolling_again_needs_the_password(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    await enable_totp(app, user.id)
    headers = {"X-CSRF-Token": await _csrf(logged_in)}
    for body in (None, {}, {"password": "Wr0ng-password!"}):
        r = await logged_in.post("/api/v1/auth/totp/enroll", json=body, headers=headers)
        assert r.status_code == 403, (body, r.text)
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        # Never toward the sign-in lock (a wrong one counts against the session instead).
        assert row.failed_login_count == 0 and row.locked_until is None
        assert row.totp_pending_secret_encrypted is None
    assert (await _fresh_sign_in(app, user, TOTP_SECRET)).status_code == 200


async def test_confirming_with_nothing_pending_is_refused(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    await enable_totp(app, user.id)
    r = await logged_in.post(
        "/api/v1/auth/totp/confirm",
        json={"code": await totp_code(app, user.id)},
        headers={"X-CSRF-Token": await _csrf(logged_in)},
    )
    assert r.status_code == 400


async def test_there_is_no_way_to_turn_2fa_off(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    await enable_totp(app, user.id)
    r = await logged_in.post(
        "/api/v1/auth/totp/disable",
        json={"password": PASSWORD},
        headers={"X-CSRF-Token": await _csrf(logged_in)},
    )
    assert r.status_code in (404, 405)
    assert not [p for p in app.openapi()["paths"] if "disable" in p]
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.totp_enabled
