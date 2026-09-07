import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.config import reset_settings_cache
from finpanel.modules.auth.models import User


async def test_login_sets_secure_cookie_and_returns_ok(
    client: httpx.AsyncClient, user: User
) -> None:
    r = await client.post(
        "/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"}
    )
    assert r.status_code == 200 and r.json() == {"status": "ok"}
    cookie = r.headers["set-cookie"]
    assert "finpanel_session=" in cookie and "HttpOnly" in cookie and "Secure" in cookie
    assert "samesite=strict" in cookie.lower()
    me = await client.get("/api/v1/auth/session")
    assert me.status_code == 200 and me.json()["user"]["email"] == user.email
    assert len(me.json()["csrf_token"]) >= 32


async def test_wrong_password_and_unknown_email_look_identical(
    client: httpx.AsyncClient, user: User
) -> None:
    a = await client.post("/api/v1/auth/login", json={"email": user.email, "password": "nope"})
    b = await client.post("/api/v1/auth/login", json={"email": "ghost@x.io", "password": "nope"})
    assert a.status_code == b.status_code == 401
    assert a.json()["detail"] == b.json()["detail"]
    assert "set-cookie" not in a.headers


async def test_lockout_after_five_failures(
    client: httpx.AsyncClient, user: User, db: AsyncSession
) -> None:
    for _ in range(5):
        await client.post("/api/v1/auth/login", json={"email": user.email, "password": "nope"})
    locked_until_after_five = (
        await db.execute(select(User.locked_until).where(User.id == user.id))
    ).scalar_one()
    good = await client.post(
        "/api/v1/auth/login", json={"email": user.email, "password": "Pa55word!x"}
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
                last = await c.post("/api/v1/auth/login", json={"email": "a@b.c", "password": "x"})
    assert last is not None and last.status_code == 429 and "retry-after" in last.headers


async def test_unknown_email_still_runs_a_password_verification(
    client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Enumeration defence: an unknown email costs the same argon2 work as a wrong password."""
    from finpanel.modules.auth import service

    calls: list[str] = []
    real = service.verify_password

    def spy(h: str, pw: str) -> bool:
        calls.append(h)
        return real(h, pw)

    monkeypatch.setattr(service, "verify_password", spy)
    await client.post("/api/v1/auth/login", json={"email": "ghost@x.io", "password": "nope"})
    assert len(calls) == 1 and calls[0].startswith("$argon2id$")


@pytest.mark.parametrize("path", ["/api/v1/auth/session", "/api/v1/auth/sessions"])
async def test_protected_routes_require_session(client: httpx.AsyncClient, path: str) -> None:
    assert (await client.get(path)).status_code == 401
