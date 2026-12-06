"""The wizard's Encryption step: show a generated master key once, then never again."""

from __future__ import annotations

import base64

import httpx
from fastapi import FastAPI

from finpanel.core.master_key import MasterKey


async def _csrf(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get("/api/v1/auth/session")).json()["csrf_token"]}


async def test_env_provided_key_is_never_returned(logged_in: httpx.AsyncClient) -> None:
    # The test app runs with FINPANEL_MASTER_KEY set: nothing to reveal, only to confirm.
    r = await logged_in.get("/api/v1/setup/encryption-key")
    assert r.status_code == 200
    assert r.json() == {"source": "env", "acknowledged": False, "key": None, "expired": False}

    r = await logged_in.post("/api/v1/setup/encryption-key/ack", headers=await _csrf(logged_in))
    assert r.status_code == 200
    assert r.json() == {"source": "env", "acknowledged": True, "key": None, "expired": False}
    # Acknowledging records the wizard step as done, so the wizard reopens past it.
    assert (await logged_in.get("/api/v1/household")).json()["setup_progress"] == {
        "encryption": "done"
    }


async def test_generated_key_is_shown_until_acknowledged(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    raw = b"g" * 32
    app.state.master_key = MasterKey(raw, "generated")
    r = await logged_in.get("/api/v1/setup/encryption-key")
    assert r.json() == {
        "source": "generated",
        "acknowledged": False,
        "key": base64.b64encode(raw).decode(),
        "expired": False,
    }
    h = await _csrf(logged_in)
    assert (await logged_in.post("/api/v1/setup/encryption-key/ack", headers=h)).json()[
        "key"
    ] is None
    # Gone for good: not after acknowledging, and not by acknowledging again.
    assert (await logged_in.get("/api/v1/setup/encryption-key")).json()["key"] is None
    assert (await logged_in.post("/api/v1/setup/encryption-key/ack", headers=h)).json()[
        "key"
    ] is None


async def test_encryption_step_cannot_be_unset_through_progress(
    logged_in: httpx.AsyncClient,
) -> None:
    h = await _csrf(logged_in)
    await logged_in.post("/api/v1/setup/encryption-key/ack", headers=h)
    r = await logged_in.put(
        "/api/v1/setup/progress", json={"steps": {"household": "done"}}, headers=h
    )
    assert r.json()["setup_progress"] == {"household": "done", "encryption": "done"}


async def test_encryption_key_requires_a_session(client: httpx.AsyncClient) -> None:
    assert (await client.get("/api/v1/setup/encryption-key")).status_code == 401
    assert (await client.post("/api/v1/setup/encryption-key/ack")).status_code in (401, 403)


async def test_every_reveal_is_audited(app: FastAPI, logged_in: httpx.AsyncClient) -> None:
    from sqlalchemy import func, select

    from finpanel.core.audit import AuditLog

    app.state.master_key = MasterKey(b"a" * 32, "generated")
    for _ in range(2):
        assert (await logged_in.get("/api/v1/setup/encryption-key")).json()["key"] is not None
    async with app.state.session_factory() as s:
        n = (
            await s.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.action == "setup.master_key_revealed")
            )
        ).scalar_one()
    assert n == 2


async def test_reveal_window_closes_with_setup_or_after_24h(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import update

    from finpanel.modules.auth.models import User

    app.state.master_key = MasterKey(b"w" * 32, "generated")
    h = await _csrf(logged_in)
    # Account older than the window: no key, flagged expired, still confirmable.
    async with app.state.session_factory() as s:
        await s.execute(update(User).values(created_at=datetime.now(UTC) - timedelta(hours=25)))
        await s.commit()
    r = (await logged_in.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True and r["acknowledged"] is False
    # Fresh account but setup already completed: same.
    async with app.state.session_factory() as s:
        await s.execute(update(User).values(created_at=datetime.now(UTC)))
        await s.commit()
    assert (await logged_in.post("/api/v1/setup/complete", headers=h)).status_code == 200
    r = (await logged_in.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True
    # Acknowledging still works and is what the wizard does after the owner read it elsewhere.
    r = (await logged_in.post("/api/v1/setup/encryption-key/ack", headers=h)).json()
    assert r["acknowledged"] is True and r["expired"] is False


async def test_a_person_added_later_does_not_reopen_the_window(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    """The window runs from the household's first login, not from whoever asks: someone added
    after it closed (setup still unfinished) mustn't be shown the key."""
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import select, update

    from finpanel.modules.auth.models import User
    from finpanel.modules.auth.service import create_user
    from tests.conftest import enable_totp, sign_in

    app.state.master_key = MasterKey(b"l" * 32, "generated")
    async with app.state.session_factory() as s:
        await s.execute(update(User).values(created_at=datetime.now(UTC) - timedelta(hours=72)))
        founder = (await s.execute(select(User))).scalar_one()
        later = await create_user(s, founder.household_id, "alex", "Pa55word!x-long")
        await s.commit()
    await enable_totp(app, later.id)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as alex:
        await sign_in(app, alex, later.id)
        r = (await alex.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True
