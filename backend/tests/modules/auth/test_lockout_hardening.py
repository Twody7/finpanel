"""The sign-in lock holds however it is pushed: no count overflows it, blocked attempts don't
escalate it, parallel guesses each count, a 2FA window is spent even when its request fails,
and a recovery code is good once even when sent twice at the same moment."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.auth import service
from finpanel.modules.auth import totp as totp_mod
from finpanel.modules.auth.models import User
from tests.conftest import PASSWORD, totp_code

WRONG = "Wrong-pass-123!"


@pytest.fixture
async def loose(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    """A client that sees a 500 as a response instead of the app's exception."""
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
        yield c


async def _set(app: FastAPI, user: User, **values: object) -> None:
    async with app.state.session_factory() as s:
        u = await s.get(User, user.id)
        assert u is not None
        for k, v in values.items():
            setattr(u, k, v)
        await s.commit()


async def _row(app: FastAPI, user: User) -> tuple[int, datetime | None]:
    async with app.state.session_factory() as s:
        row = (
            await s.execute(
                select(User.failed_login_count, User.locked_until).where(User.id == user.id)
            )
        ).one()
    return row.failed_login_count, row.locked_until


async def _login(c: httpx.AsyncClient, password: str) -> httpx.Response:
    return await c.post("/api/v1/auth/login", json={"username": "dave", "password": password})


async def test_a_high_failure_count_still_locks(
    app: FastAPI, user: User, loose: httpx.AsyncClient
) -> None:
    """At count 41 the lock's doubling used to overflow timedelta: every wrong password was a
    500 that rolled back, so no lock was ever set again."""
    await _set(
        app, user, failed_login_count=41, locked_until=datetime.now(UTC) - timedelta(seconds=1)
    )
    statuses = [(await _login(loose, WRONG)).status_code for _ in range(3)]
    assert statuses == [401, 401, 401]
    _, locked_until = await _row(app, user)
    assert locked_until is not None and locked_until > datetime.now(UTC)
    assert (await _login(loose, PASSWORD)).status_code == 401  # locked: like a wrong password


async def test_no_lock_is_longer_than_an_hour(
    app: FastAPI, user: User, loose: httpx.AsyncClient
) -> None:
    await _set(app, user, failed_login_count=2_000_000_000, locked_until=None)
    assert (await _login(loose, WRONG)).status_code == 401
    count, locked_until = await _row(app, user)
    assert locked_until is not None
    assert locked_until <= datetime.now(UTC) + service.LOCK_CAP
    assert service.LOCK_CAP <= timedelta(hours=1)
    assert count <= service.MAX_COUNTED  # the count itself stays bounded


async def test_attempts_while_locked_do_not_escalate(
    app: FastAPI, user: User, loose: httpx.AsyncClient
) -> None:
    for _ in range(5):
        await _login(loose, WRONG)
    count, first_lock = await _row(app, user)
    assert count == 5 and first_lock is not None
    for _ in range(20):
        assert (await _login(loose, WRONG)).status_code == 401
    assert await _row(app, user) == (5, first_lock)


async def test_a_code_step_that_fails_still_spends_its_window(
    app: FastAPI, user: User, loose: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whatever goes wrong after the window is taken (an error, a rollback), it stays spent: a
    500 used to bring it back, so one window took any number of codes."""
    assert (await _login(loose, PASSWORD)).json() == {"status": "totp_required"}

    async def boom(*_: object) -> str:
        raise RuntimeError("after the window was taken")

    monkeypatch.setattr(service, "_totp_secret", boom)
    assert (await loose.post("/api/v1/auth/totp", json={"code": "000000"})).status_code == 500
    monkeypatch.undo()
    again = await loose.post("/api/v1/auth/totp", json={"code": await totp_code(app, user.id)})
    assert again.status_code == 401 and again.json()["type"].endswith("totp-expired")


async def test_a_high_count_at_the_code_step_spends_the_window(
    app: FastAPI, user: User, loose: httpx.AsyncClient
) -> None:
    await _set(
        app, user, failed_login_count=41, locked_until=datetime.now(UTC) - timedelta(seconds=1)
    )
    assert (await _login(loose, PASSWORD)).json() == {"status": "totp_required"}
    wrong = await loose.post("/api/v1/auth/totp", json={"code": "000000"})
    assert wrong.status_code == 423
    ok = await loose.post("/api/v1/auth/totp", json={"code": await totp_code(app, user.id)})
    assert ok.status_code == 401  # the window went with the wrong code


async def test_parallel_wrong_passwords_each_count(
    app: FastAPI, user: User, loose: httpx.AsyncClient
) -> None:
    rs = await asyncio.gather(*[_login(loose, f"Wrong-pass-{i}!") for i in range(10)])
    assert all(r.status_code == 401 for r in rs)
    count, locked_until = await _row(app, user)
    assert count == service.MAX_FAILURES
    assert locked_until is not None and locked_until > datetime.now(UTC)


async def test_a_recovery_code_sent_twice_at_once_works_once(app: FastAPI, user: User) -> None:
    """Both code steps are held at the person's row lock, then let go together: they take
    turns, and the second finds the code spent."""
    from tests.modules.auth.test_password_recheck import _waiting_on_locks

    code = "abcd-efgh-jkmn"
    await _set(app, user, recovery_codes_hash=[totp_mod.hash_code(code)])
    clients = []
    try:
        for _ in range(2):
            c = httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
                base_url="https://testserver",
            )
            clients.append(c)
            assert (await _login(c, PASSWORD)).json() == {"status": "totp_required"}
        async with app.state.session_factory() as holder:
            await holder.execute(select(User).where(User.id == user.id).with_for_update())
            steps = [
                asyncio.create_task(c.post("/api/v1/auth/totp", json={"code": code}))
                for c in clients
            ]
            await _waiting_on_locks(app, 2)
            await holder.rollback()
        rs = await asyncio.gather(*steps)
    finally:
        for c in clients:
            await c.aclose()
    assert sorted(r.status_code for r in rs) == [200, 401]
