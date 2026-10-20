"""Google Drive for backups: the connection (device flow), its folder, and what Admin shows.

The client ID and secret are the person's own (their Google Cloud project) and are saved
through the generic settings endpoint. Everything finpanel learns while connecting is kept in
internal settings (`SettingDescriptor.internal`): the refresh token (secret), the folder's id
and name, and the account's email. The device code of a connection in progress never leaves
this api process (`PendingStore`).
"""

from __future__ import annotations

import contextlib
import uuid
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Final, Literal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import record as audit
from finpanel.core.registry import ProbeResult
from finpanel.modules.gdrive import errors
from finpanel.modules.gdrive.google import GoogleDriveProvider
from finpanel.modules.gdrive.provider import (
    Denied,
    DriveError,
    DriveFile,
    DriveFolder,
    DriveFolderMissing,
    DriveNotConfigured,
    DriveProvider,
    Pending,
    SlowDown,
    Tokens,
)
from finpanel.modules.gdrive.schemas import GdriveStatusOut
from finpanel.modules.settings.service import SettingsService

GROUP = "gdrive"
CLIENT_ID: Final = "gdrive.client_id"
CLIENT_SECRET: Final = "gdrive.client_secret"  # noqa: S105 (a settings key, not a secret)
REFRESH_TOKEN: Final = "gdrive.refresh_token"  # noqa: S105 (a settings key, not a secret)
FOLDER_ID: Final = "gdrive.folder_id"
FOLDER_NAME_KEY: Final = "gdrive.folder_name_hint"
ACCOUNT_EMAIL: Final = "gdrive.account_email"
FOLDER_URL = "https://drive.google.com/drive/folders/{}"
# RFC 8628: each "slow_down" adds five seconds to the polling interval.
SLOW_DOWN_STEP = 5

ProviderFactory = Callable[[str, str, str | None], DriveProvider]
PollState = Literal["pending", "connected", "denied", "expired"]


def google_factory(client_id: str, client_secret: str, refresh: str | None) -> DriveProvider:
    return GoogleDriveProvider(client_id, client_secret, refresh)


# How every caller builds its provider: the routes, the probe and the worker's uploads. The
# test suite swaps in FakeDriveProvider here (tests/modules/gdrive/conftest.py).
FACTORY: ProviderFactory = google_factory


def validate_client_id(value: Any) -> None:
    if (
        isinstance(value, str)
        and value.strip()
        and not value.strip().endswith(".apps.googleusercontent.com")
    ):
        raise ValueError(errors.CLIENT_ID_SHAPE)


@dataclass
class PendingFlow:
    device_code: str
    interval: int
    # time.monotonic() deadlines, server-side; the browser only ever gets seconds from now.
    expires_at: float
    next_poll_at: float
    folder_name: str
    # The refresh token Google handed over, kept here (memory only) until the account and the
    # folder are read: Google spends the device code when it grants, so a failure after that
    # is retried from here, never by polling again.
    granted: str | None = None
    # A poll is talking to Google: an overlapping one answers "pending" by itself.
    busy: bool = False

    def __repr__(self) -> str:
        return f"PendingFlow(interval={self.interval}, granted={self.granted is not None})"


class PendingStore:
    """The one connection in progress, held by this api process only. A restart forgets it (the
    person starts again), and the device code is never written anywhere."""

    def __init__(self) -> None:
        self.flow: PendingFlow | None = None


@dataclass(frozen=True)
class ConnectStart:
    user_code: str
    verification_url: str
    expires_in: int
    interval: int


async def credentials(svc: SettingsService) -> tuple[str, str]:
    client_id = str(await svc.get(CLIENT_ID) or "").strip()
    secret = str(await svc.get(CLIENT_SECRET) or "").strip()
    if not client_id or not secret:
        raise DriveNotConfigured("no client ID or secret")
    return client_id, secret


async def start_connect(
    svc: SettingsService, store: PendingStore, folder_name: str, *, now: float
) -> ConnectStart:
    client_id, secret = await credentials(svc)
    provider = FACTORY(client_id, secret, None)
    try:
        code = await provider.start_device_flow()
    finally:
        await provider.aclose()
    store.flow = PendingFlow(
        device_code=code.device_code,
        interval=code.interval,
        expires_at=now + code.expires_in,
        next_poll_at=now + code.interval,
        folder_name=folder_name,
    )
    return ConnectStart(code.user_code, code.verification_url, code.expires_in, code.interval)


async def _keep_or_make_folder(provider: DriveProvider, stored: str, name: str) -> DriveFolder:
    """The folder finpanel already uses while Drive still has it (a Reconnect after a revoked
    grant), else a new one under the name the person typed."""
    if stored:
        with contextlib.suppress(DriveFolderMissing):
            found = await provider.folder_info(stored)
            if found is not None:
                return found
    return await provider.create_folder(name)


async def poll_connect(
    svc: SettingsService,
    session: AsyncSession,
    store: PendingStore,
    actor: uuid.UUID | None,
    *,
    now: float,
) -> tuple[PollState, int]:
    """One step of the device flow. Google is never asked before the interval it set, nor by
    two polls at once: an early or overlapping poll answers "pending" by itself."""
    flow = store.flow
    if flow is None or now >= flow.expires_at:
        store.flow = None
        return "expired", 0
    if flow.busy or now < flow.next_poll_at:
        return "pending", flow.interval
    # Claim the slot before the first await, so a call that fails still waits its turn.
    flow.next_poll_at = now + flow.interval
    flow.busy = True
    try:
        client_id, secret = await credentials(svc)
        if flow.granted is None:
            provider = FACTORY(client_id, secret, None)
            try:
                outcome = await provider.poll_device_flow(flow.device_code)
            finally:
                await provider.aclose()
            if isinstance(outcome, Pending | SlowDown):
                if isinstance(outcome, SlowDown):
                    flow.interval += SLOW_DOWN_STEP
                    flow.next_poll_at = now + flow.interval
                return "pending", flow.interval
            if not isinstance(outcome, Tokens):
                if store.flow is flow:  # a new Connect may have replaced it meanwhile
                    store.flow = None
                return ("denied" if isinstance(outcome, Denied) else "expired"), flow.interval
            flow.granted = outcome.refresh_token
        granted = flow.granted
        if not await _finish_connect(svc, session, store, flow, granted, client_id, secret, actor):
            return "expired", 0
    finally:
        flow.busy = False
    if store.flow is flow:  # a Connect begun during the writes is the person's new attempt
        store.flow = None
    return "connected", flow.interval


async def _finish_connect(
    svc: SettingsService,
    session: AsyncSession,
    store: PendingStore,
    flow: PendingFlow,
    granted: str,
    client_id: str,
    secret: str,
    actor: uuid.UUID | None,
) -> bool:
    """Reads the account and settles the folder with the grant, then stores the connection.
    Nothing is written until every Google call has succeeded. False when the flow was dropped
    meanwhile (a Disconnect or a new Connect): that grant must not connect."""
    provider = FACTORY(client_id, secret, granted)
    try:
        email = await provider.account_email()
        folder = await _keep_or_make_folder(
            provider, str(await svc.get(FOLDER_ID) or ""), flow.folder_name
        )
    finally:
        await provider.aclose()
    if store.flow is not flow:
        return False
    await svc.set(REFRESH_TOKEN, granted, actor)
    await svc.set(FOLDER_ID, folder.id, actor)
    await svc.set(FOLDER_NAME_KEY, folder.name, actor)
    await svc.set(ACCOUNT_EMAIL, email or "", actor)
    await audit(
        session,
        "gdrive.connected",
        actor_user_id=actor,
        target_type="integration",
        target_id="google-drive",
        metadata={},
    )
    return True


async def disconnect(
    svc: SettingsService,
    session: AsyncSession,
    actor: uuid.UUID | None,
    *,
    store: PendingStore | None = None,
) -> None:
    """Revokes the grant at Google (best effort: it must work offline too) and forgets it,
    with any connect still in progress, so an approval that lands later connects nothing. The
    client ID and secret stay, so Connect works again at once."""
    if store is not None:
        store.flow = None
    refresh = str(await svc.get(REFRESH_TOKEN) or "")
    if refresh:
        with contextlib.suppress(DriveError):
            client_id, secret = await credentials(svc)
            provider = FACTORY(client_id, secret, refresh)
            try:
                await provider.revoke()
            finally:
                await provider.aclose()
    for key in (REFRESH_TOKEN, FOLDER_ID, FOLDER_NAME_KEY, ACCOUNT_EMAIL):
        await svc.unset(key, actor)
    await audit(
        session,
        "gdrive.disconnected",
        actor_user_id=actor,
        target_type="integration",
        target_id="google-drive",
        metadata={},
    )


async def status(svc: SettingsService) -> GdriveStatusOut:
    client_id = str(await svc.get(CLIENT_ID) or "").strip()
    configured = bool(client_id) and await svc.is_set(CLIENT_SECRET)
    folder_id = str(await svc.get(FOLDER_ID) or "")
    connected = configured and bool(folder_id) and await svc.is_set(REFRESH_TOKEN)
    if not connected:
        return GdriveStatusOut(
            configured=configured,
            connected=False,
            email=None,
            folder_name=None,
            folder_url=None,
            connected_at=None,
        )
    return GdriveStatusOut(
        configured=True,
        connected=True,
        email=str(await svc.get(ACCOUNT_EMAIL) or "") or None,
        folder_name=str(await svc.get(FOLDER_NAME_KEY) or "") or None,
        folder_url=FOLDER_URL.format(folder_id),
        connected_at=await connected_at(svc),
    )


async def connected_at(svc: SettingsService) -> datetime | None:
    """When the current connection was made: the newest write of its grant or its folder
    (a Reconnect writes both). None while neither is stored."""
    marks = [t for t in (await svc.stored_at(REFRESH_TOKEN), await svc.stored_at(FOLDER_ID)) if t]
    return max(marks) if marks else None


@dataclass(frozen=True)
class DriveSession:
    """A connected provider bound to finpanel's folder: what backups upload to, list and prune."""

    provider: DriveProvider
    folder_id: str

    async def upload(self, path: Path) -> DriveFile:
        return await self.provider.upload(self.folder_id, path.name, path)

    async def files(self) -> list[DriveFile]:
        return await self.provider.list_files(self.folder_id)

    async def delete(self, file_id: str) -> None:
        await self.provider.delete(file_id)


@contextlib.asynccontextmanager
async def open_session(svc: SettingsService) -> AsyncIterator[DriveSession | None]:
    """The connected Drive and its folder, checked to still exist; None while Drive isn't
    connected. Raises DriveError: DriveFolderMissing for a deleted or trashed folder."""
    refresh = str(await svc.get(REFRESH_TOKEN) or "")
    folder_id = str(await svc.get(FOLDER_ID) or "")
    if not refresh or not folder_id:
        yield None
        return
    client_id, secret = await credentials(svc)
    provider = FACTORY(client_id, secret, refresh)
    try:
        if await provider.folder_info(folder_id) is None:
            raise DriveFolderMissing("the backup folder is gone")
        yield DriveSession(provider, folder_id)
    finally:
        await provider.aclose()


async def probe_gdrive(svc: SettingsService) -> ProbeResult:
    """Refreshes the grant, reads the account and checks the folder: the whole chain a backup
    needs. It writes nothing."""
    try:
        await credentials(svc)
        async with open_session(svc) as drive:
            if drive is None:
                return ProbeResult(
                    status="failed", detail=errors.NOT_CONNECTED, reason="not_connected"
                )
            email = await drive.provider.account_email()
    except DriveError as exc:
        if not isinstance(exc, DriveNotConfigured):  # no request went out: nothing to log
            errors.log_failure(exc)
        return ProbeResult(
            status="failed", detail=errors.message(exc), reason=errors.probe_reason(exc)
        )
    who = email or "your Google account"
    return ProbeResult(status="ok", detail=f"Connected as {who}. The backup folder is there.")
