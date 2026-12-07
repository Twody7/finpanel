"""The code step's three failures are told apart by problem type, so the sign-in page can say
what went wrong: the pre-auth window is gone (sign in again), the code was refused (sign in
again and use the current code), or the account is locked (and until when)."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pyotp
import pytest
from fastapi import FastAPI
from sqlalchemy import select, update

from finpanel.core.audit import AuditLog
from finpanel.core.deps import PRE_AUTH_COOKIE
from finpanel.modules.auth.models import PreAuth, User

PASSWORD = "Pa55word!x"
PROBLEMS = "https://finpanel.dev/problems"


@pytest.fixture
def user(user_without_2fa: User) -> User:
    """These tests set 2FA up themselves."""
    return user_without_2fa


@pytest.fixture
async def totp_secret(logged_in: httpx.AsyncClient) -> str:
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post("/api/v1/auth/totp/enroll", headers={"X-CSRF-Token": csrf})
    secret: str = pyotp.parse_uri(r.json()["otpauth_uri"]).secret
    confirm = await logged_in.post(
        "/api/v1/auth/totp/confirm",
        json={"code": pyotp.TOTP(secret).now()},
        headers={"X-CSRF-Token": csrf},
    )
    assert confirm.status_code == 200
    return secret


@pytest.fixture
async def fresh(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
        yield c


async def _password(c: httpx.AsyncClient, user: User, password: str = PASSWORD) -> httpx.Response:
    return await c.post(
        "/api/v1/auth/login", json={"username": user.username, "password": password}
    )


def _clears_pre_auth_cookie(r: httpx.Response) -> bool:
    set_cookie = r.headers.get("set-cookie", "")
    return f"{PRE_AUTH_COOKIE}=" in set_cookie and "Max-Age=0" in set_cookie


async def test_missing_pre_auth_cookie_is_expired(fresh: httpx.AsyncClient) -> None:
    r = await fresh.post("/api/v1/auth/totp", json={"code": "123456"})
    assert r.status_code == 401
    assert r.json()["type"] == f"{PROBLEMS}/totp-expired"
    assert _clears_pre_auth_cookie(r)


async def test_unknown_pre_auth_token_is_expired(fresh: httpx.AsyncClient) -> None:
    r = await fresh.post(
        "/api/v1/auth/totp",
        json={"code": "123456"},
        headers={"Cookie": f"{PRE_AUTH_COOKIE}=not-a-real-token"},
    )
    assert r.status_code == 401
    assert r.json()["type"] == f"{PROBLEMS}/totp-expired"
    assert _clears_pre_auth_cookie(r)


async def test_expired_pre_auth_token_is_expired(
    fresh: httpx.AsyncClient, user: User, totp_secret: str, app: FastAPI
) -> None:
    assert (await _password(fresh, user)).json() == {"status": "totp_required"}
    async with app.state.session_factory() as s:
        await s.execute(update(PreAuth).values(expires_at=datetime.now(UTC) - timedelta(seconds=1)))
        await s.commit()
    # Even the right code cannot rescue an expired window.
    code = pyotp.TOTP(totp_secret).at(int(datetime.now(UTC).timestamp()) + 30)
    r = await fresh.post("/api/v1/auth/totp", json={"code": code})
    assert r.status_code == 401
    assert r.json()["type"] == f"{PROBLEMS}/totp-expired"
    assert _clears_pre_auth_cookie(r)


async def test_wrong_code_is_invalid_and_counted(
    fresh: httpx.AsyncClient, user: User, totp_secret: str, app: FastAPI
) -> None:
    await _password(fresh, user)
    r = await fresh.post("/api/v1/auth/totp", json={"code": "000000"})
    assert r.status_code == 401
    body = r.json()
    assert body["type"] == f"{PROBLEMS}/totp-invalid"
    # No attempt counter leaks into the answer.
    assert "remaining" not in r.text and "locked_until" not in body
    assert _clears_pre_auth_cookie(r)
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.failed_login_count == 1 and row.locked_until is None
        actions = [a for (a,) in await s.execute(select(AuditLog.action))]
        assert actions.count("login.failure") == 1


async def test_fifth_wrong_code_locks_and_says_until_when(
    fresh: httpx.AsyncClient, user: User, totp_secret: str, app: FastAPI
) -> None:
    for _ in range(4):
        await _password(fresh, user)
        r = await fresh.post("/api/v1/auth/totp", json={"code": "000000"})
        assert r.json()["type"] == f"{PROBLEMS}/totp-invalid"
    await _password(fresh, user)
    r = await fresh.post("/api/v1/auth/totp", json={"code": "000000"})
    assert r.status_code == 423
    body = r.json()
    assert body["type"] == f"{PROBLEMS}/account-locked"
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.locked_until is not None
        assert datetime.fromisoformat(body["locked_until"]) == row.locked_until
        actions = [a for (a,) in await s.execute(select(AuditLog.action))]
    assert actions.count("login.failure") == 5 and actions.count("login.locked") == 1
    assert int(r.headers["retry-after"]) > 0
    assert _clears_pre_auth_cookie(r)


async def test_code_step_while_locked_is_refused_even_with_the_right_code(
    fresh: httpx.AsyncClient, user: User, totp_secret: str, app: FastAPI
) -> None:
    """A pre-auth window opened before the lock must not get round it: the next attempt gets
    the locked answer, audited like a blocked password attempt (not counted), and the lock is
    not moved."""
    other = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await _password(other, user)  # a second window, opened before the lock
    for _ in range(5):
        await _password(fresh, user)
        await fresh.post("/api/v1/auth/totp", json={"code": "000000"})
    async with app.state.session_factory() as s:
        until = (await s.execute(select(User.locked_until).where(User.id == user.id))).scalar_one()
    assert until is not None

    code = pyotp.TOTP(totp_secret).at(int(datetime.now(UTC).timestamp()) + 30)
    r = await other.post("/api/v1/auth/totp", json={"code": code})
    await other.aclose()
    assert r.status_code == 423
    assert r.json()["type"] == f"{PROBLEMS}/account-locked"
    assert datetime.fromisoformat(r.json()["locked_until"]) == until
    assert "finpanel_session" not in r.headers.get("set-cookie", "")
    assert _clears_pre_auth_cookie(r)
    async with app.state.session_factory() as s:
        row = (await s.execute(select(User).where(User.id == user.id))).scalar_one()
        assert row.locked_until == until and row.failed_login_count == 5
        actions = [a for (a,) in await s.execute(select(AuditLog.action))]
    assert actions.count("login.blocked") == 1 and actions.count("login.success") == 1


async def test_password_step_while_locked_answers_exactly_like_an_unknown_user(
    fresh: httpx.AsyncClient, user: User, totp_secret: str
) -> None:
    """The password step never says an account is locked: that would tell anyone that the
    username exists. The lock is only named to someone who has just proved the password."""
    for _ in range(5):
        await _password(fresh, user)
        await fresh.post("/api/v1/auth/totp", json={"code": "000000"})
    locked = await _password(fresh, user)
    ghost = await fresh.post("/api/v1/auth/login", json={"username": "ghost", "password": "x"})

    def shape(r: httpx.Response) -> tuple[int, dict[str, str], list[str]]:
        body = {k: v for k, v in r.json().items() if k != "request_id"}
        headers = sorted(k for k in r.headers if k not in {"x-request-id", "content-length"})
        return r.status_code, body, headers

    assert shape(locked) == shape(ghost)
    assert locked.status_code == 401 and locked.json()["type"] == f"{PROBLEMS}/unauthorized"
