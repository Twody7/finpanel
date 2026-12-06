import httpx
from fastapi import FastAPI
from sqlalchemy import func, select

from finpanel.modules.auth.models import PreAuth, Session, User
from finpanel.modules.auth.service import create_pre_auth, drop_all_sessions
from tests.conftest import login


async def test_mutations_require_csrf(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.post("/api/v1/auth/logout")
    assert r.status_code == 403 and r.json()["type"].endswith("/forbidden")


async def test_logout_revokes_session(logged_in: httpx.AsyncClient) -> None:
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 204
    assert (await logged_in.get("/api/v1/auth/session")).status_code == 401


async def test_list_and_revoke_other_session(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    # second login from "another device"
    other = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="https://testserver",
        headers={"User-Agent": "other-device"},
    )
    assert (await login(app, other, user.id)).status_code == 200
    me = (await logged_in.get("/api/v1/auth/session")).json()
    sessions = (await logged_in.get("/api/v1/auth/sessions")).json()
    assert len(sessions) == 2 and sum(s["current"] for s in sessions) == 1
    target = next(s for s in sessions if not s["current"])
    r = await logged_in.delete(
        f"/api/v1/auth/sessions/{target['id']}", headers={"X-CSRF-Token": me["csrf_token"]}
    )
    assert r.status_code == 204
    assert (await other.get("/api/v1/auth/session")).status_code == 401
    await other.aclose()


async def test_drop_all_sessions_ends_every_session_and_pre_auth(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    async with app.state.session_factory() as s:
        await create_pre_auth(s, await s.get(User, user.id))
        await s.commit()
    async with app.state.session_factory() as s:
        assert await drop_all_sessions(s) >= 1
        await s.commit()
    async with app.state.session_factory() as s:
        assert (await s.execute(select(func.count()).select_from(Session))).scalar_one() == 0
        assert (await s.execute(select(func.count()).select_from(PreAuth))).scalar_one() == 0
    assert (await logged_in.get("/api/v1/auth/session")).status_code == 401


async def test_a_non_ascii_csrf_header_is_refused_not_a_500(
    logged_in: httpx.AsyncClient,
) -> None:
    r = await logged_in.put(
        "/api/v1/auth/tours", json={"off": True}, headers={"X-CSRF-Token": "é".encode("latin-1")}
    )
    assert r.status_code == 403
