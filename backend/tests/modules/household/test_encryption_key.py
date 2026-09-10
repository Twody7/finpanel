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
    assert r.json() == {"source": "env", "acknowledged": False, "key": None}

    r = await logged_in.post("/api/v1/setup/encryption-key/ack", headers=await _csrf(logged_in))
    assert r.status_code == 200
    assert r.json() == {"source": "env", "acknowledged": True, "key": None}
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
