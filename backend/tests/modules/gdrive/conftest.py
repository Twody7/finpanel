"""An in-memory Google Drive for the suite, and helpers to set a connection up."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi import FastAPI

from finpanel.modules.gdrive import service
from finpanel.modules.gdrive.provider import (
    DeviceCode,
    DriveFile,
    DriveFolder,
    Pending,
    PollOutcome,
)
from finpanel.modules.settings.service import SettingsService

CLIENT = "123-invented.apps.googleusercontent.com"


class FakeDriveProvider:
    """Every call is recorded in `calls`. `raise_on["upload"] = [None, DriveUnreachable("x")]`
    lets the next upload through and makes the one after raise; the list empties as it is
    used."""

    def __init__(self) -> None:
        self.device = DeviceCode(
            user_code="ABCD-EFGH",
            verification_url="https://www.google.com/device",
            device_code="dev-code-1",
            interval=5,
            expires_in=1800,
        )
        self.outcomes: list[PollOutcome] = []
        self.email: str | None = "person@example.com"
        self.folders: dict[str, DriveFolder] = {}
        self.files: dict[str, tuple[DriveFile, str]] = {}
        self.raise_on: dict[str, list[Exception | None]] = {}
        self.calls: list[str] = []
        self.uploaded: list[str] = []
        self.deleted: list[str] = []
        self.revoked = False
        self._n = 0
        self._clock = datetime(2026, 10, 1, 3, 0, tzinfo=UTC)

    def _check(self, name: str) -> None:
        self.calls.append(name)
        queue = self.raise_on.get(name)
        if queue:
            exc = queue.pop(0)
            if exc is not None:
                raise exc

    def _id(self, prefix: str) -> str:
        self._n += 1
        return f"{prefix}{self._n}"

    def add_folder(self, name: str = "finpanel backups") -> DriveFolder:
        folder_id = self._id("folder")
        folder = DriveFolder(folder_id, name, f"https://drive.google.com/drive/folders/{folder_id}")
        self.folders[folder_id] = folder
        return folder

    def add_file(self, folder_id: str, name: str, size: int = 10) -> DriveFile:
        self._clock += timedelta(minutes=1)
        f = DriveFile(self._id("file"), name, size, self._clock)
        self.files[f.id] = (f, folder_id)
        return f

    def names(self, folder_id: str) -> list[str]:
        return sorted(f.name for f, parent in self.files.values() if parent == folder_id)

    async def start_device_flow(self) -> DeviceCode:
        self._check("start_device_flow")
        return self.device

    async def poll_device_flow(self, device_code: str) -> PollOutcome:
        self._check("poll_device_flow")
        assert device_code == self.device.device_code
        return self.outcomes.pop(0) if self.outcomes else Pending()

    async def account_email(self) -> str | None:
        self._check("account_email")
        return self.email

    async def create_folder(self, name: str) -> DriveFolder:
        self._check("create_folder")
        return self.add_folder(name)

    async def folder_info(self, folder_id: str) -> DriveFolder | None:
        self._check("folder_info")
        return self.folders.get(folder_id)

    async def upload(self, folder_id: str, name: str, path: Path) -> DriveFile:
        self._check("upload")
        self.uploaded.append(name)
        return self.add_file(folder_id, name, (await asyncio.to_thread(path.stat)).st_size)

    async def list_files(self, folder_id: str) -> list[DriveFile]:
        self._check("list_files")
        return [f for f, parent in self.files.values() if parent == folder_id]

    async def delete(self, file_id: str) -> None:
        self._check("delete")
        f, _ = self.files.pop(file_id)
        self.deleted.append(f.name)

    async def revoke(self) -> None:
        self._check("revoke")
        self.revoked = True

    async def aclose(self) -> None:
        return None


@pytest.fixture
def fake_drive(monkeypatch: pytest.MonkeyPatch) -> FakeDriveProvider:
    """The routes, the probe and the worker's uploads all build their provider through
    `service.FACTORY`: one patch reaches every one of them, and nothing reaches Google."""
    fake = FakeDriveProvider()
    monkeypatch.setattr(service, "FACTORY", lambda *_args: fake)
    return fake


class Clock:
    """A `time.monotonic` stand-in the test moves by hand."""

    def __init__(self, now: float = 1000.0) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


async def configure(
    app: FastAPI, *, connected: bool = False, fake: FakeDriveProvider | None = None
) -> None:
    """Saves an invented client ID and secret; with `connected`, also a refresh token and a
    folder the fake holds."""
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        await svc.set(service.CLIENT_ID, CLIENT, None)
        await svc.set(service.CLIENT_SECRET, "invented-secret", None)
        if connected:
            assert fake is not None
            folder = fake.add_folder()
            await svc.set(service.REFRESH_TOKEN, "invented-refresh", None)
            await svc.set(service.FOLDER_ID, folder.id, None)
            await svc.set(service.FOLDER_NAME_KEY, folder.name, None)
            await svc.set(service.ACCOUNT_EMAIL, "person@example.com", None)
        await s.commit()
