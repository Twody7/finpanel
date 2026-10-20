from __future__ import annotations

import asyncio
import logging
import re
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, update

from finpanel.modules.gdrive import errors, service
from finpanel.modules.gdrive.deps import get_clock
from finpanel.modules.gdrive.provider import (
    Denied,
    DriveApiDisabled,
    DriveAuthRevoked,
    DriveClientRejected,
    DriveRefused,
    DriveUnreachable,
    Expired,
    PollOutcome,
    SlowDown,
    Tokens,
)
from finpanel.modules.household.models import Household
from finpanel.modules.settings.models import Setting
from finpanel.modules.settings.service import SettingsService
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
    assert r.json()["detail"] == "Add the client ID and secret you created in Google Cloud first."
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
    status = done["status"]
    assert isinstance(status, dict)
    connected_at = status.pop("connected_at")
    assert status == {
        "configured": True,
        "connected": True,
        "email": "person@example.com",
        "folder_name": "Family backups",
        "folder_url": "https://drive.google.com/drive/folders/folder1",
    }
    assert isinstance(connected_at, str) and connected_at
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
    async with app.state.session_factory() as s:
        keys = set((await s.execute(select(Setting.key))).scalars())
    assert {"gdrive.client_id", "gdrive.client_secret"} <= keys
    assert (
        not {
            "gdrive.refresh_token",
            "gdrive.folder_id",
            "gdrive.folder_name_hint",
            "gdrive.account_email",
        }
        & keys
    )
    status = (await logged_in.get(f"{BASE}/status")).json()
    assert status == {
        "configured": True,
        "connected": False,
        "email": None,
        "folder_name": None,
        "folder_url": None,
        "connected_at": None,
    }


async def test_the_status_says_when_the_connection_was_made(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await configure(app, connected=False)
    assert (await logged_in.get(f"{BASE}/status")).json()["connected_at"] is None
    await configure(app, connected=True, fake=fake_drive)
    made = datetime(2026, 10, 1, 9, 30, tzinfo=UTC)
    async with app.state.session_factory() as s:
        await s.execute(
            update(Setting).where(Setting.key == service.REFRESH_TOKEN).values(updated_at=made)
        )
        # A Reconnect writes the folder too: the newer of the two is when it was made.
        await s.execute(
            update(Setting)
            .where(Setting.key == service.FOLDER_ID)
            .values(updated_at=made + timedelta(minutes=1))
        )
        await s.commit()
    status = (await logged_in.get(f"{BASE}/status")).json()
    assert status["connected"] is True
    assert datetime.fromisoformat(status["connected_at"]) == made + timedelta(minutes=1)


def test_no_drive_message_mentions_a_server_or_a_time_of_day() -> None:
    # The person may run finpanel on a laptop, and backups may run weekly or at noon. Nor do
    # they need to know Google's name for a client ID and secret ("OAuth client").
    for text in (*errors.MESSAGES.values(), errors.CLIENT_ID_SHAPE):
        assert "server" not in text and "tonight" not in text
        assert "oauth" not in text.lower()
    assert errors.UNREACHABLE == (
        "finpanel couldn't reach Google. Check that the computer finpanel runs on is online, "
        "then try again."
    )
    assert errors.QUOTA_FULL == (
        "Your Google Drive is full. Free some space there; finpanel tries again with the next "
        "backup."
    )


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
        # Lasting: the Connect dialog stops and says what to do, rather than keep polling.
        (DriveApiDisabled("x"), 409, "api_disabled"),
        (DriveRefused("x"), 409, "error"),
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


async def test_a_failure_after_approval_keeps_the_grant_so_trying_again_connects(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_drive: FakeDriveProvider,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Google spends the device code when it hands the tokens over: a retry that polled again
    # would read "expired" after the person did approve.
    grants: list[str | None] = []

    def factory(_id: str, _secret: str, refresh: str | None) -> FakeDriveProvider:
        grants.append(refresh)
        return fake_drive

    monkeypatch.setattr(service, "FACTORY", factory)
    await configure(app)
    await _connect(logged_in)
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh")]
    fake_drive.raise_on["create_folder"] = [DriveUnreachable("x")]
    clock.now += 5
    r = await logged_in.post(f"{BASE}/connect/poll", headers=await csrf(logged_in))
    assert r.status_code == 502 and r.json()["reason"] == "unreachable"
    assert (await logged_in.get(f"{BASE}/status")).json()["connected"] is False
    clock.now += 5
    done = await _poll(logged_in)
    assert done["state"] == "connected"
    assert done["status"]["folder_name"] == "finpanel backups"  # type: ignore[index]
    assert fake_drive.calls.count("poll_device_flow") == 1
    # The retry finished the connection with the grant it was given, not a new poll.
    assert grants[-1] == "invented-refresh"
    async with app.state.session_factory() as s:
        row = (
            await s.execute(select(Setting).where(Setting.key == "gdrive.refresh_token"))
        ).scalar_one()
        assert row.value_encrypted is not None


async def test_a_google_failure_while_polling_carries_its_reason_and_waits_its_turn(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, clock: Clock
) -> None:
    await configure(app)
    await _connect(logged_in)
    fake_drive.raise_on["poll_device_flow"] = [DriveUnreachable("x")]
    clock.now += 5
    r = await logged_in.post(f"{BASE}/connect/poll", headers=await csrf(logged_in))
    assert r.status_code == 502 and r.json()["detail"] == errors.UNREACHABLE
    # The failed call used its slot: an immediate retry is answered here.
    assert (await _poll(logged_in))["state"] == "pending"
    assert fake_drive.calls.count("poll_device_flow") == 1
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh")]
    clock.now += 5
    assert (await _poll(logged_in))["state"] == "connected"


async def test_overlapping_polls_ask_google_once(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_drive: FakeDriveProvider,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Two tabs, or a client retrying fast: only one of them may spend the device code.
    real = fake_drive.poll_device_flow

    async def slow(device_code: str) -> PollOutcome:
        await asyncio.sleep(0.2)
        return await real(device_code)

    monkeypatch.setattr(fake_drive, "poll_device_flow", slow)
    await configure(app)
    await _connect(logged_in)
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh")]
    clock.now += 5
    headers = await csrf(logged_in)

    async def after_the_interval() -> httpx.Response:
        # Google is slow (the adapter retries): the next slot comes while the first call
        # is still out.
        await asyncio.sleep(0.05)
        clock.now += 5
        return await logged_in.post(f"{BASE}/connect/poll", headers=headers)

    answers = await asyncio.gather(
        logged_in.post(f"{BASE}/connect/poll", headers=headers),
        logged_in.post(f"{BASE}/connect/poll", headers=headers),
        after_the_interval(),
    )
    assert sorted(r.json()["state"] for r in answers) == ["connected", "pending", "pending"]
    assert fake_drive.calls.count("poll_device_flow") == 1


async def test_disconnect_also_drops_a_connect_in_progress(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider, clock: Clock
) -> None:
    await configure(app, connected=True, fake=fake_drive)
    await _connect(logged_in)
    r = await logged_in.delete(BASE, headers=await csrf(logged_in))
    assert r.status_code == 204
    # An approval that lands after Disconnect must not connect.
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh-2")]
    clock.now += 5
    assert (await _poll(logged_in))["state"] == "expired"
    assert "poll_device_flow" not in fake_drive.calls
    assert (await logged_in.get(f"{BASE}/status")).json()["connected"] is False


async def test_a_disconnect_while_the_connection_is_being_finished_wins(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_drive: FakeDriveProvider,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real = fake_drive.account_email

    async def slow() -> str | None:
        await asyncio.sleep(0.3)
        return await real()

    monkeypatch.setattr(fake_drive, "account_email", slow)
    await configure(app)
    await _connect(logged_in)
    fake_drive.outcomes = [Tokens(refresh_token="invented-refresh")]
    clock.now += 5
    headers = await csrf(logged_in)

    async def disconnect_meanwhile() -> httpx.Response:
        await asyncio.sleep(0.1)
        return await logged_in.delete(BASE, headers=headers)

    polled, gone = await asyncio.gather(
        logged_in.post(f"{BASE}/connect/poll", headers=headers), disconnect_meanwhile()
    )
    assert gone.status_code == 204
    assert polled.json()["state"] == "expired"
    assert (await logged_in.get(f"{BASE}/status")).json()["connected"] is False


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
    fake_drive.raise_on["folder_info"] = [DriveClientRejected("x")]
    assert (await probe())["reason"] == "auth_rejected"
    fake_drive.raise_on["folder_info"] = [DriveUnreachable("x")]
    failed = await probe()
    assert (failed["status"], failed["reason"]) == ("failed", "unreachable")
    assert failed["detail"] == errors.UNREACHABLE
    fake_drive.raise_on["folder_info"] = [DriveApiDisabled("x")]
    off = await probe()
    assert (off["status"], off["reason"]) == ("failed", "api_disabled")
    assert off["detail"] == errors.API_DISABLED
    fake_drive.raise_on["folder_info"] = [DriveRefused("x")]
    refused = await probe()
    assert (refused["status"], refused["reason"]) == ("failed", "refused")
    assert refused["detail"] == errors.REFUSED
    fake_drive.folders.clear()
    assert (await probe())["reason"] == "folder_missing"


async def test_a_refused_probe_logs_googles_reason_and_nothing_secret(
    app: FastAPI,
    logged_in: httpx.AsyncClient,
    fake_drive: FakeDriveProvider,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Test connection's "refused" copy sends the person to the api's log for Google's reason:
    the probe writes it there, as Connect does, with the status and reason codes only."""
    await configure(app, connected=True, fake=fake_drive)
    fake_drive.raise_on["folder_info"] = [
        DriveRefused("Google Drive answered 403 (insufficientPermissions)")
    ]
    with caplog.at_level(logging.WARNING, logger="finpanel.gdrive"):
        r = await logged_in.post("/api/v1/settings/probe/gdrive", headers=await csrf(logged_in))
    assert r.json()["reason"] == "refused"
    (record,) = [r for r in caplog.records if r.name == "finpanel.gdrive"]
    assert record.levelno == logging.WARNING
    assert getattr(record, "reason", None) == "error"
    assert "insufficientPermissions" in str(getattr(record, "detail", ""))
    for secret in ("invented-secret", "invented-refresh", "person@example.com"):
        assert secret not in caplog.text


async def test_a_probe_that_finds_drive_unconnected_logs_nothing(
    app: FastAPI, logged_in: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    await configure(app)
    with caplog.at_level(logging.WARNING, logger="finpanel.gdrive"):
        r = await logged_in.post("/api/v1/settings/probe/gdrive", headers=await csrf(logged_in))
    assert r.json()["reason"] == "not_connected"
    assert not [r for r in caplog.records if r.name == "finpanel.gdrive"]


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


async def test_a_connect_started_while_another_finishes_is_left_in_place(
    app: FastAPI, household: Household, fake_drive: FakeDriveProvider
) -> None:
    """The finishing poll's last awaits are its writes: a Connect begun meanwhile is the
    person's new attempt, and the finished one must not wipe it."""
    await configure(app)
    store = service.PendingStore()
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        await service.start_connect(svc, store, "finpanel backups", now=0.0)
        fake_drive.outcomes = [Tokens(refresh_token="invented-refresh")]
        newer = service.PendingFlow("dev-2", 5, 1000.0, 0.0, "other folder")
        real_set = svc.set

        async def set_then_restart(key: str, value: object, actor: object) -> None:
            await real_set(key, value, actor)  # type: ignore[arg-type]
            store.flow = newer

        svc.set = set_then_restart  # type: ignore[method-assign]
        state, _ = await service.poll_connect(svc, s, store, None, now=10.0)
    assert state == "connected"
    assert store.flow is newer


async def test_a_probe_with_no_client_logs_nothing_as_no_request_went_out(
    logged_in: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING, logger="finpanel.gdrive"):
        r = await logged_in.post("/api/v1/settings/probe/gdrive", headers=await csrf(logged_in))
    assert r.json()["reason"] == "not_configured"
    assert [x for x in caplog.records if x.name == "finpanel.gdrive"] == []
