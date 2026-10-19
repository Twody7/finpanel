from __future__ import annotations

import re
import uuid
from collections.abc import Iterator

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.gdrive import errors
from finpanel.modules.gdrive.deps import get_clock
from finpanel.modules.gdrive.provider import (
    Denied,
    DriveAuthRevoked,
    DriveClientRejected,
    DriveUnreachable,
    Expired,
    SlowDown,
    Tokens,
)
from finpanel.modules.settings.models import Setting
from tests.modules.expenses.conftest import csrf
from tests.modules.gdrive.conftest import Clock, FakeDriveProvider, configure

BASE = "/api/v1/integrations/google-drive"
HTTP_METHODS = {"get", "post", "put", "patch", "delete"}


@pytest.fixture
def clock(app: FastAPI) -> Iterator[Clock]:
    c = Clock()
    app.dependency_overrides[get_clock] = lambda: c
    yield c
    app.dependency_overrides.pop(get_clock, None)


async def _connect(client: httpx.AsyncClient, name: str = "finpanel backups") -> httpx.Response:
    return await client.post(
        f"{BASE}/connect", json={"folder_name": name}, headers=await csrf(client)
    )


async def _poll(client: httpx.AsyncClient) -> dict[str, object]:
    r = await client.post(f"{BASE}/connect/poll", headers=await csrf(client))
    assert r.status_code == 200, r.text
    return dict(r.json())


async def test_connecting_without_a_client_says_what_to_add_first(
    logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    r = await _connect(logged_in)
    assert r.status_code == 409
    assert r.json()["detail"] == "Add your Google OAuth client ID and secret first."
    assert r.json()["reason"] == "not_configured"
    assert fake_drive.calls == []


async def test_the_whole_connect_flow_paces_itself_and_stores_the_grant_encrypted(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, clock: Clock
) -> None:
    await configure(app)
    r = await _connect(logged_in, "  Family backups ")
    assert r.status_code == 200
    assert r.json() == {
        "user_code": "ABCD-EFGH",
        "verification_url": "https://www.google.com/device",
        "expires_in": 1800,
        "interval": 5,
    }
    assert "device_code" not in r.text and "dev-code-1" not in r.text
    # Before the interval Google asked for: answered here, Google isn't asked.
    assert (await _poll(logged_in))["state"] == "pending"
    assert "poll_device_flow" not in fake_drive.calls
    fake_drive.outcomes = [SlowDown(), Tokens(refresh_token="invented-refresh")]
    clock.now += 5
    slowed = await _poll(logged_in)
    assert (slowed["state"], slowed["interval"]) == ("pending", 10)
    clock.now += 5
    await _poll(logged_in)
    assert fake_drive.calls.count("poll_device_flow") == 1
    clock.now += 5
    done = await _poll(logged_in)
    assert done["state"] == "connected"
    assert done["status"] == {
        "configured": True,
        "connected": True,
        "email": "person@example.com",
        "folder_name": "Family backups",
        "folder_url": "https://drive.google.com/drive/folders/folder1",
    }
    keys = {i["key"] for i in (await logged_in.get("/api/v1/settings/schema")).json()}
    assert "gdrive.client_id" in keys and "gdrive.client_secret" in keys
    assert not {"gdrive.refresh_token", "gdrive.folder_id", "gdrive.account_email"} & keys
    async with app.state.session_factory() as s:
        row = (
            await s.execute(select(Setting).where(Setting.key == "gdrive.refresh_token"))
        ).scalar_one()
        assert row.value_encrypted is not None and row.value_plain is None


@pytest.mark.parametrize(("outcome", "state"), [(Denied(), "denied"), (Expired(), "expired")])
async def test_a_refusal_or_an_expired_code_ends_the_flow(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_drive: FakeDriveProvider,
    clock: Clock,
    outcome: object,
    state: str,
) -> None:
    await configure(app)
    await _connect(logged_in)
    fake_drive.outcomes = [outcome]  # type: ignore[list-item]
    clock.now += 5
    assert (await _poll(logged_in))["state"] == state
    clock.now += 5
    assert (await _poll(logged_in))["state"] == "expired"
    assert fake_drive.calls.count("poll_device_flow") == 1


async def test_a_code_past_its_lifetime_expires_without_asking_google(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, clock: Clock
) -> None:
    # Server-side monotonic deadlines only: the browser's clock is never consulted.
    await configure(app)
    await _connect(logged_in)
    clock.now += 1800
    assert (await _poll(logged_in))["state"] == "expired"
    assert "poll_device_flow" not in fake_drive.calls


async def test_reconnecting_keeps_the_folder_drive_still_has(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, clock: Clock
) -> None:
    await configure(app, connected=True, fake=fake_drive)
    await _connect(logged_in, "Another name")
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh-2")]
    clock.now += 5
    done = await _poll(logged_in)
    assert done["state"] == "connected"
    assert "create_folder" not in fake_drive.calls
    assert done["status"]["folder_name"] == "finpanel backups"  # type: ignore[index]


async def test_reconnecting_after_the_folder_went_makes_a_new_one(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, clock: Clock
) -> None:
    await configure(app, connected=True, fake=fake_drive)
    fake_drive.folders.clear()
    await _connect(logged_in, "New home")
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh-2")]
    clock.now += 5
    done = await _poll(logged_in)
    assert "create_folder" in fake_drive.calls
    assert done["status"]["folder_name"] == "New home"  # type: ignore[index]


async def test_disconnect_revokes_and_forgets_the_grant_but_keeps_the_client(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await configure(app, connected=True, fake=fake_drive)
    r = await logged_in.delete(BASE, headers=await csrf(logged_in))
    assert r.status_code == 204 and fake_drive.revoked
    status = (await logged_in.get(f"{BASE}/status")).json()
    assert status == {
        "configured": True,
        "connected": False,
        "email": None,
        "folder_name": None,
        "folder_url": None,
    }


async def test_disconnect_works_while_google_is_unreachable(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await configure(app, connected=True, fake=fake_drive)
    fake_drive.raise_on["revoke"] = [DriveUnreachable("down")]
    r = await logged_in.delete(BASE, headers=await csrf(logged_in))
    assert r.status_code == 204
    assert (await logged_in.get(f"{BASE}/status")).json()["connected"] is False


@pytest.mark.parametrize(
    ("error", "status", "reason"),
    [
        (DriveUnreachable("x"), 502, "unreachable"),
        (DriveClientRejected("x"), 409, "client_rejected"),
    ],
)
async def test_google_failures_carry_their_reason(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_drive: FakeDriveProvider,
    error: Exception,
    status: int,
    reason: str,
) -> None:
    await configure(app)
    fake_drive.raise_on["start_device_flow"] = [error]
    r = await _connect(logged_in)
    assert r.status_code == status and r.json()["reason"] == reason
    assert r.json()["detail"] == errors.MESSAGES[reason]  # type: ignore[index]


@pytest.mark.parametrize("name", ["   ", "x" * 101, "bad\nname"])
async def test_the_folder_needs_a_plain_name(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, name: str
) -> None:
    await configure(app)
    assert (await _connect(logged_in, name)).status_code == 422


async def test_a_client_id_that_isnt_one_is_refused_on_save(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.put(
        "/api/v1/settings/gdrive.client_id",
        json={"value": "GOCSPX-this-is-a-secret"},
        headers=await csrf(logged_in),
    )
    assert r.status_code == 400 and ".apps.googleusercontent.com" in r.json()["detail"]
    # A secret pasted into the wrong field is never echoed back.
    assert "GOCSPX" not in r.text


async def test_the_probe_checks_the_whole_chain(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    async def probe() -> dict[str, object]:
        r = await logged_in.post("/api/v1/settings/probe/gdrive", headers=await csrf(logged_in))
        return dict(r.json())

    assert (await probe())["reason"] == "not_configured"
    await configure(app)
    assert (await probe())["reason"] == "not_connected"
    await configure(app, connected=True, fake=fake_drive)
    ok = await probe()
    assert ok["status"] == "ok" and "person@example.com" in str(ok["detail"])
    fake_drive.raise_on["folder_info"] = [DriveAuthRevoked("x")]
    assert (await probe())["reason"] == "revoked"
    fake_drive.folders.clear()
    assert (await probe())["reason"] == "folder_missing"


def _routes(app: FastAPI) -> list[tuple[str, str]]:
    out = []
    for raw, item in app.openapi()["paths"].items():
        if raw.startswith("/integrations/google-drive"):
            path = "/api/v1" + re.sub(r"\{[^}]+\}", str(uuid.uuid4()), raw)
            out.extend((m.upper(), path) for m in item if m in HTTP_METHODS)
    assert len(out) == 4
    return out


async def test_every_drive_route_needs_a_session(app: FastAPI, client: httpx.AsyncClient) -> None:
    for method, path in _routes(app):
        assert (await client.request(method, path)).status_code == 401, (method, path)


async def test_every_drive_mutation_needs_csrf(app: FastAPI, logged_in: httpx.AsyncClient) -> None:
    for method, path in _routes(app):
        if method != "GET":
            assert (await logged_in.request(method, path)).status_code == 403, (method, path)
