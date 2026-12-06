"""Where finpanel asks a signed-in person for their password again (changing it, setting up
2FA again, the Household card's people), five wrong ones sign that session out: the person
signs in again, under the sign-in lock. The sign-in lock itself never refuses a right one, so
a stranger who keeps it up can't stop the owner acting from an open session. Replacing 2FA
signs out every other session, and both it and a password change end every 2FA step still
open."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pyotp
import pytest
from fastapi import FastAPI
from sqlalchemy import select, text

from finpanel.modules.auth.models import PreAuth, User
from tests.conftest import PASSWORD, sign_in, totp_code

PROBLEMS = "https://finpanel.dev/problems"
NEW = "N3w-Passw0rd!!"
WRONG = "Wrong-passw0rd!"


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


async def _lock_sign_in(app: FastAPI, user: User) -> None:
    async with app.state.session_factory() as s:
        u = await s.get(User, user.id)
        assert u is not None
        u.failed_login_count = 9
        u.locked_until = datetime.now(UTC) + timedelta(hours=1)
        await s.commit()


async def _change(c: httpx.AsyncClient, csrf: str, current: str) -> httpx.Response:
    return await c.post(
        "/api/v1/auth/password",
        json={"current_password": current, "new_password": NEW},
        headers={"X-CSRF-Token": csrf},
    )


async def test_five_wrong_rechecks_sign_the_session_out(
    app: FastAPI, client: httpx.AsyncClient, other: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    await sign_in(app, other, user.id)  # another browser of the same person
    for _ in range(4):
        r = await _change(client, csrf, WRONG)
        assert r.status_code == 400, r.text
    assert (await client.get("/api/v1/auth/session")).status_code == 200
    r = await _change(client, csrf, WRONG)
    assert r.status_code == 401, r.text
    assert (await client.get("/api/v1/auth/session")).status_code == 401
    # Only that session: the person's other browser, and the sign-in lock, are untouched.
    assert (await other.get("/api/v1/auth/session")).status_code == 200
    row = await _row(app, user)
    assert row.failed_login_count == 0 and row.locked_until is None


async def test_wrong_rechecks_count_across_routes_per_session(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    h = {"X-CSRF-Token": csrf}
    assert (await _change(client, csrf, WRONG)).status_code == 400
    r = await client.post("/api/v1/auth/totp/enroll", json={"password": WRONG}, headers=h)
    assert r.status_code == 403
    for _ in range(2):
        r = await client.post(
            "/api/v1/auth/people", json={"username": "alex", "password": WRONG}, headers=h
        )
        assert r.status_code == 403
    r = await client.post(
        "/api/v1/auth/people", json={"username": "alex", "password": WRONG}, headers=h
    )
    assert r.status_code == 401
    assert (await client.get("/api/v1/auth/session")).status_code == 401


async def test_a_stranger_keeping_sign_in_locked_never_stops_a_right_recheck(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    """Knowing only the username, anyone can keep the sign-in lock up: the owner, already
    signed in, must still be able to change the password, set up 2FA again and manage
    people."""
    csrf = await sign_in(app, client, user.id)
    h = {"X-CSRF-Token": csrf}
    await _lock_sign_in(app, user)
    r = await client.post(
        "/api/v1/auth/people", json={"username": "alex", "password": PASSWORD}, headers=h
    )
    assert r.status_code == 201, r.text
    r = await client.post("/api/v1/auth/totp/enroll", json={"password": PASSWORD}, headers=h)
    assert r.status_code == 200, r.text
    assert (await _change(client, csrf, PASSWORD)).status_code == 204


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


async def _waiting_on_locks(app: FastAPI, n: int) -> None:
    """Until `n` connections of this test's database wait on a lock (no fixed sleep)."""
    async with app.state.session_factory() as s:
        for _ in range(1000):
            waiting = (
                await s.execute(
                    text(
                        "select count(*) from pg_stat_activity "
                        "where datname = current_database() and wait_event_type = 'Lock'"
                    )
                )
            ).scalar_one()
            if waiting >= n:
                return
            # pg_stat_activity is a snapshot held for the transaction: end it to see anew.
            await s.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError(f"expected {n} requests waiting on the person's row lock")


async def test_a_code_step_waiting_on_a_password_change_never_outlives_it(
    app: FastAPI, other: httpx.AsyncClient, user: User
) -> None:
    """A code step that reached the person's row while a password (or 2FA) change held it
    must not open a session after the change: the window is spent only under that lock."""
    r = await other.post("/api/v1/auth/login", json={"username": "dave", "password": PASSWORD})
    assert r.json() == {"status": "totp_required"}
    code = await totp_code(app, user.id)
    async with app.state.session_factory() as change:
        # What a change does: the person's row locked, then every open code step ended.
        await change.execute(select(User).where(User.id == user.id).with_for_update())
        step = asyncio.create_task(other.post("/api/v1/auth/totp", json={"code": code}))
        await _waiting_on_locks(app, 1)
        await change.execute(PreAuth.__table__.delete().where(PreAuth.user_id == user.id))
        await change.commit()
    r = await step
    assert r.status_code == 401 and r.json()["type"] == f"{PROBLEMS}/totp-expired"


@pytest.mark.parametrize(("route", "refused"), [("password", 400), ("enroll", 403)])
async def test_rechecks_already_in_flight_stop_at_the_cap(
    app: FastAPI, client: httpx.AsyncClient, user: User, route: str, refused: int
) -> None:
    """Requests past the session check before the cap is reached still get no guess once it
    is: five wrong ones queue, then the right one, all held at the person's row lock; the
    right one, checked after the fifth wrong, is refused and the session is ended."""
    csrf = await sign_in(app, client, user.id)
    h = {"X-CSRF-Token": csrf}

    def call(password: str) -> "asyncio.Task[httpx.Response]":
        if route == "password":
            body = {"current_password": password, "new_password": NEW}
            return asyncio.create_task(client.post("/api/v1/auth/password", json=body, headers=h))
        return asyncio.create_task(
            client.post("/api/v1/auth/totp/enroll", json={"password": password}, headers=h)
        )

    async with app.state.session_factory() as holder:
        await holder.execute(select(User).where(User.id == user.id).with_for_update())
        wrong = []
        for i in range(5):
            wrong.append(call(WRONG))
            await _waiting_on_locks(app, i + 1)
        right = call(PASSWORD)
        await _waiting_on_locks(app, 6)
        await holder.rollback()
    statuses = [(await t).status_code for t in wrong]
    assert statuses == [refused] * 4 + [401]
    r = await right
    assert r.status_code == 401 and r.json()["type"] == f"{PROBLEMS}/session-ended", r.text


async def test_a_signed_out_session_names_why(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    csrf = await sign_in(app, client, user.id)
    for _ in range(4):
        await _change(client, csrf, WRONG)
    r = await _change(client, csrf, WRONG)
    assert r.status_code == 401 and r.json()["type"] == f"{PROBLEMS}/session-ended"


async def test_row_locks_give_up_instead_of_hanging(
    app: FastAPI, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A lock-order mistake must fail fast, not hang every sign-in of that person."""
    from sqlalchemy.exc import DBAPIError

    from finpanel.modules.auth import service

    monkeypatch.setattr(service, "LOCK_TIMEOUT", "200ms")
    async with app.state.session_factory() as holder:
        await holder.execute(select(User).where(User.id == user.id).with_for_update())
        async with app.state.session_factory() as s:
            with pytest.raises(DBAPIError):
                await asyncio.wait_for(service.lock_user(s, user.id), timeout=5)
        await holder.rollback()


async def test_a_lock_wait_past_the_timeout_answers_busy(
    app: FastAPI, client: httpx.AsyncClient, user: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A lock timeout is a 503 the person can act on (try again), not a bare 500."""
    from finpanel.modules.auth import service

    monkeypatch.setattr(service, "LOCK_TIMEOUT", "200ms")
    csrf = await sign_in(app, client, user.id)
    async with app.state.session_factory() as holder:
        await holder.execute(select(User).where(User.id == user.id).with_for_update())
        r = await _change(client, csrf, PASSWORD)
        await holder.rollback()
    assert r.status_code == 503, r.text
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.json()["type"] == f"{PROBLEMS}/busy"
    assert r.json()["detail"] == "finpanel is busy with this right now. Try again in a moment."
    assert r.headers["retry-after"] == "5"


async def test_a_session_signed_out_meanwhile_gets_the_plain_reason(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    """Signed out elsewhere while the re-check waited: no word about wrong passwords."""
    csrf = await sign_in(app, client, user.id)
    async with app.state.session_factory() as holder:
        await holder.execute(select(User).where(User.id == user.id).with_for_update())
        step = asyncio.create_task(_change(client, csrf, PASSWORD))
        await _waiting_on_locks(app, 1)
        await holder.execute(
            text("update session set revoked_at = now() where user_id = :u"), {"u": user.id}
        )
        await holder.commit()
    r = await step
    assert r.status_code == 401 and r.json()["type"] == f"{PROBLEMS}/session-ended"
    assert r.json()["detail"] == "This browser was signed out. Sign in again."
