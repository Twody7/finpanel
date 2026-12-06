"""The wizard's Encryption step: show a generated master key once, then never again."""

from __future__ import annotations

import base64
from typing import Any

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

    from finpanel.modules.household.models import Household

    app.state.master_key = MasterKey(b"w" * 32, "generated")
    h = await _csrf(logged_in)
    # Household older than the window: no key, flagged expired, still confirmable.
    async with app.state.session_factory() as s:
        await s.execute(
            update(Household).values(created_at=datetime.now(UTC) - timedelta(hours=25))
        )
        await s.commit()
    r = (await logged_in.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True and r["acknowledged"] is False
    # Fresh household but setup already completed: same.
    async with app.state.session_factory() as s:
        await s.execute(update(Household).values(created_at=datetime.now(UTC)))
        await s.commit()
    assert (await logged_in.post("/api/v1/setup/complete", headers=h)).status_code == 200
    r = (await logged_in.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True
    # Acknowledging still works and is what the wizard does after the owner read it elsewhere.
    r = (await logged_in.post("/api/v1/setup/encryption-key/ack", headers=h)).json()
    assert r["acknowledged"] is True and r["expired"] is False


async def _alex_signed_in(app: FastAPI) -> tuple[httpx.AsyncClient, str, Any]:
    from sqlalchemy import select

    from finpanel.modules.auth.models import User
    from finpanel.modules.auth.service import create_user
    from tests.conftest import enable_totp, sign_in

    async with app.state.session_factory() as s:
        founder = (await s.execute(select(User).where(User.username == "dave"))).scalar_one()
        later = await create_user(s, founder.household_id, "alex", "Pa55word!x-long")
        await s.commit()
    await enable_totp(app, later.id)
    alex = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    csrf = await sign_in(app, alex, later.id)
    return alex, csrf, founder.id


async def _age_everything(app: FastAPI, hours: int) -> None:
    from datetime import UTC, datetime, timedelta

    from sqlalchemy import update

    from finpanel.modules.auth.models import User
    from finpanel.modules.household.models import Household

    then = datetime.now(UTC) - timedelta(hours=hours)
    async with app.state.session_factory() as s:
        await s.execute(update(User).values(created_at=then))
        await s.execute(update(Household).values(created_at=then))
        await s.commit()


async def test_a_person_added_later_does_not_reopen_the_window(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    """The window runs from when the household was set up, not from whoever asks: someone
    added after it closed (setup still unfinished) mustn't be shown the key."""
    app.state.master_key = MasterKey(b"l" * 32, "generated")
    await _age_everything(app, 72)
    alex, _, _ = await _alex_signed_in(app)
    async with alex:
        r = (await alex.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True


async def test_removing_the_founder_does_not_reopen_the_window(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    """Once the founder is gone the remover holds the earliest login: the window must not
    start again from it."""
    app.state.master_key = MasterKey(b"r" * 32, "generated")
    await _age_everything(app, 72)
    alex, csrf, founder_id = await _alex_signed_in(app)
    async with alex:
        r = await alex.post(
            f"/api/v1/auth/people/{founder_id}/remove",
            json={"password": "Pa55word!x-long"},
            headers={"X-CSRF-Token": csrf},
        )
        assert r.status_code == 204, r.text
        r = (await alex.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is None and r["expired"] is True


async def test_a_new_bootstrap_after_reset_account_opens_the_window_again(
    app: FastAPI, client: httpx.AsyncClient, household: object
) -> None:
    """The window opens at bootstrap: after reset-account (household kept, however old) the
    new first login gets its 24 hours."""
    from tests.conftest import BOOTSTRAP_TOKEN

    app.state.master_key = MasterKey(b"b" * 32, "generated")
    await _age_everything(app, 72)
    r = await client.post(
        "/api/v1/setup/bootstrap",
        json={
            "username": "newuser",
            "password": "Pa55word!x-long",
            "bootstrap_token": BOOTSTRAP_TOKEN,
        },
    )
    assert r.status_code == 200, r.text
    from sqlalchemy import select

    from finpanel.modules.auth.models import User
    from tests.conftest import enable_totp, sign_in

    async with app.state.session_factory() as s:
        new_id = (await s.execute(select(User.id).where(User.username == "newuser"))).scalar_one()
    await enable_totp(app, new_id)
    await sign_in(app, client, new_id)
    r = (await client.get("/api/v1/setup/encryption-key")).json()
    assert r["key"] is not None and r["expired"] is False
