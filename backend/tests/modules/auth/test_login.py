from datetime import timedelta

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.config import reset_settings_cache
from finpanel.modules.auth.models import Session, User


async def test_login_sets_secure_cookie_and_returns_ok(
    client: httpx.AsyncClient, user: User
) -> None:
    r = await client.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    cookie = r.headers["set-cookie"]
    assert "finpanel_session=" in cookie and "HttpOnly" in cookie and "Secure" in cookie
    assert "samesite=strict" in cookie.lower()
    me = await client.get("/api/v1/auth/session")
    assert me.status_code == 200 and me.json()["user"]["username"] == user.username
    assert len(me.json()["csrf_token"]) >= 32


async def test_login_rejects_invalid_username_shape(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/auth/login", json={"username": "Not Valid!", "password": "x"})
    assert r.status_code == 422


async def test_wrong_password_and_unknown_username_look_identical(
    client: httpx.AsyncClient, user: User
) -> None:
    a = await client.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "nope"}
    )
    b = await client.post("/api/v1/auth/login", json={"username": "ghost", "password": "nope"})
    assert a.status_code == b.status_code == 401
    assert a.json()["detail"] == b.json()["detail"]
    assert "set-cookie" not in a.headers


async def test_lockout_after_five_failures(
    client: httpx.AsyncClient, user: User, db: AsyncSession
) -> None:
    for _ in range(5):
        await client.post(
            "/api/v1/auth/login", json={"username": user.username, "password": "nope"}
        )
    locked_until_after_five = (
        await db.execute(select(User.locked_until).where(User.id == user.id))
    ).scalar_one()
    good = await client.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    assert good.status_code == 401  # locked accounts fail like a bad password
    actions = [a for (a,) in await db.execute(select(AuditLog.action))]
    assert actions.count("login.failure") == 5 and "login.locked" in actions
    # The sixth (correct-password) attempt hits the still-active lock: it is audited
    # distinctly, counted towards the next lock's escalation, but must not extend or
    # recompute the current lock (that would let an attacker keep the user locked out).
    assert actions.count("login.blocked") == 1
    row = (await db.execute(select(User).where(User.id == user.id))).scalar_one()
    assert row.failed_login_count == 6
    assert row.locked_until == locked_until_after_five


async def test_rate_limit_on_auth_routes(monkeypatch: pytest.MonkeyPatch, user: User) -> None:
    # The autouse `_env` fixture raises the auth rate limit to 1000 so the rest of this
    # suite can log in repeatedly; drop it back to the real default here and build a
    # dedicated app + client so the shared `client` fixture is unaffected.
    from finpanel.main import create_app

    monkeypatch.setenv("FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE", "10")
    reset_settings_cache()
    application = create_app()
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            last = None
            for _ in range(11):
                last = await c.post(
                    "/api/v1/auth/login", json={"username": "someone", "password": "x"}
                )
    assert last is not None and last.status_code == 429 and "retry-after" in last.headers


async def test_unknown_username_still_runs_a_password_verification(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Enumeration defence: an unknown username costs the same argon2 work as a wrong
    password."""
    from finpanel.modules.auth import service

    calls: list[str] = []
    real = service.verify_password

    def spy(h: str, pw: str) -> bool:
        calls.append(h)
        return real(h, pw)

    monkeypatch.setattr(service, "verify_password", spy)
    await client.post("/api/v1/auth/login", json={"username": "ghost", "password": "nope"})
    assert len(calls) == 1 and calls[0].startswith("$argon2id$")


@pytest.mark.parametrize("path", ["/api/v1/auth/session", "/api/v1/auth/sessions"])
async def test_protected_routes_require_session(client: httpx.AsyncClient, path: str) -> None:
    assert (await client.get(path)).status_code == 401


async def test_session_idle_minutes_setting_overrides_env_default(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    """`security.session_idle_minutes` is registered, editable and audited, but was never
    actually read when creating a session - only the env-configured default was used. Once
    set via the settings API, a freshly created session must use it."""
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.put(
        "/api/v1/settings/security.session_idle_minutes",
        json={"value": 5},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 200

    login = await logged_in.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    assert login.status_code == 200

    async with app.state.session_factory() as s:
        row = (
            (
                await s.execute(
                    select(Session)
                    .where(Session.user_id == user.id)
                    .order_by(Session.created_at.desc())
                )
            )
            .scalars()
            .first()
        )
        assert row is not None
        assert row.idle_expires_at - row.last_seen_at == timedelta(minutes=5)


async def test_junk_x_forwarded_for_does_not_crash_login(
    client: httpx.AsyncClient, user: User, db: AsyncSession
) -> None:
    """A client-supplied X-Forwarded-For must never be trusted (nginx only overwrites
    X-Real-IP), and a malformed value must not reach the INET `ip` column and 500 the
    request - it must fail the same way as any other bad login."""
    r = await client.post(
        "/api/v1/auth/login",
        json={"username": user.username, "password": "wrong"},
        headers={"X-Forwarded-For": "hello"},
    )
    assert r.status_code == 401
    row = (
        await db.execute(select(AuditLog).where(AuditLog.action == "login.failure"))
    ).scalar_one()
    # A forwarding header without nginx's X-Real-IP means the request did not come through
    # the bundled proxy, so nothing about its origin is trustworthy: the ip is recorded as
    # unknown - never the spoofed "hello" value, which would otherwise 500 the request
    # against the INET column, and never a guess.
    assert row.ip is None


async def test_login_username_is_case_insensitive(client: httpx.AsyncClient, user: User) -> None:
    r = await client.post(
        "/api/v1/auth/login", json={"username": user.username.upper(), "password": "Pa55word!x"}
    )
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    me = await client.get("/api/v1/auth/session")
    assert me.json()["user"]["username"] == user.username  # stored case is preserved


async def test_usernames_that_differ_only_by_case_collide(app: FastAPI, user: User) -> None:
    from sqlalchemy.exc import IntegrityError

    from finpanel.modules.auth.service import create_user

    async with app.state.session_factory() as s:
        with pytest.raises(IntegrityError):
            await create_user(s, user.household_id, user.username.upper(), "Pa55word!x-long")


async def _strict_auth_limit_app(monkeypatch: pytest.MonkeyPatch, api_limit: int = 300) -> FastAPI:
    from finpanel.main import create_app

    monkeypatch.setenv("FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE", "10")
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_API_PER_MINUTE", str(api_limit))
    reset_settings_cache()
    return create_app()


async def test_reading_the_session_neither_trips_nor_spends_the_sign_in_limit(
    monkeypatch: pytest.MonkeyPatch, user: User
) -> None:
    """Every page load reads the session first: reloads and several tabs must not hit the
    sign-in limit, and must not use up the sign-in attempts it allows either."""
    application = await _strict_auth_limit_app(monkeypatch)
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            reads = [await c.get("/api/v1/auth/session") for _ in range(30)]
            logins = [
                await c.post("/api/v1/auth/login", json={"username": "someone", "password": "x"})
                for _ in range(11)
            ]
    assert all(r.status_code == 401 for r in reads)
    assert all(r.status_code == 401 for r in logins[:10])
    assert logins[10].status_code == 429 and "retry-after" in logins[10].headers


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/v1/auth/totp"),
        ("POST", "/api/v1/auth/logout"),
        ("POST", "/api/v1/auth/session"),
        ("GET", "/api/v1/auth/session/"),
        ("HEAD", "/api/v1/auth/session"),
        ("GET", "/api/v1/auth/sessions"),
        ("GET", "/api/v1/auth/sessions/"),
        ("GET", "/api/v1/auth/anything"),
    ],
)
async def test_everything_else_under_auth_keeps_the_strict_limit(
    monkeypatch: pytest.MonkeyPatch, pg_url: str, method: str, path: str
) -> None:
    application = await _strict_auth_limit_app(monkeypatch)
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            last = None
            for _ in range(11):
                last = await c.request(method, path, json=None if method == "HEAD" else {})
    assert last is not None and last.status_code == 429 and "retry-after" in last.headers


async def test_reading_the_session_is_still_under_the_general_limit(
    monkeypatch: pytest.MonkeyPatch, pg_url: str
) -> None:
    application = await _strict_auth_limit_app(monkeypatch, api_limit=3)
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            rs = [await c.get("/api/v1/auth/session") for _ in range(4)]
    assert [r.status_code for r in rs[:3]] == [401, 401, 401]
    assert rs[3].status_code == 429
    assert 1 <= int(rs[3].headers["retry-after"]) <= 60
