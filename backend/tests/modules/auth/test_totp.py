import httpx
import pyotp
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.auth.models import User


async def _csrf(c: httpx.AsyncClient) -> str:
    return (await c.get("/api/v1/auth/session")).json()["csrf_token"]


async def test_enrol_confirm_and_login_with_totp(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    csrf = await _csrf(logged_in)
    r = await logged_in.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 200
    uri = r.json()["otpauth_uri"]
    secret = pyotp.parse_uri(uri).secret
    assert "issuer=finpanel" in uri and user.email in uri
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

    # new login now requires TOTP
    fresh = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    r = await fresh.post("/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"})
    assert r.json() == {"status": "totp_required"}
    assert (await fresh.get("/api/v1/auth/session")).status_code == 401
    r = await fresh.post("/api/v1/auth/totp", json={"code": "123456"})
    assert r.status_code == 401
    # pre-auth cookie was consumed by the failed attempt; log in again
    await fresh.post("/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"})
    r = await fresh.post("/api/v1/auth/totp", json={"code": pyotp.TOTP(secret).now()})
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    assert (await fresh.get("/api/v1/auth/session")).status_code == 200

    # replay of the same code is rejected
    replay = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    )
    await replay.post("/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"})
    r = await replay.post("/api/v1/auth/totp", json={"code": pyotp.TOTP(secret).now()})
    assert r.status_code == 401

    # recovery code works exactly once
    rc = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await rc.post("/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"})
    assert (await rc.post("/api/v1/auth/totp", json={"code": codes[0]})).status_code == 200
    rc2 = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await rc2.post("/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"})
    assert (await rc2.post("/api/v1/auth/totp", json={"code": codes[0]})).status_code == 401
    for c in (fresh, replay, rc, rc2):
        await c.aclose()


async def test_disable_requires_password(logged_in: httpx.AsyncClient, user: User) -> None:
    csrf = await _csrf(logged_in)
    r = await logged_in.post(
        "/api/v1/auth/totp/disable",
        json={"password": "wrong"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 400
