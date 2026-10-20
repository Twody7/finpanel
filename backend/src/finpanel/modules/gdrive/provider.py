"""The port finpanel talks to for Google Drive, and the plain data it exchanges.

Nothing here knows Google exists. `google.py` is the only module that knows Google's URLs,
field names and errors. Tests drive `FakeDriveProvider` (tests/modules/gdrive/conftest.py),
never the network.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Protocol


class DriveError(Exception):
    """Base for every failure the adapter reports. Messages never quote a response body."""


class DriveNotConfigured(DriveError):  # noqa: N818
    """No client ID or secret is saved."""


class DriveClientRejected(DriveError):  # noqa: N818
    """Google refused the OAuth client: a wrong client ID or secret, or the wrong client type."""


class DriveAuthRevoked(DriveError):  # noqa: N818
    """The refresh token no longer works: revoked by the person, or expired (a Testing app)."""


class DriveUnreachable(DriveError):  # noqa: N818
    """Google or the network failed (no answer, a 5xx, a rate limit that lasted); worth
    retrying later."""


class DriveApiDisabled(DriveError):  # noqa: N818
    """The Google Cloud project's Drive API is turned off: the grant works, Drive refuses."""


class DriveRefused(DriveError):  # noqa: N818
    """Google refused a request in a way trying again won't change (a 4xx with no reason of
    its own here)."""


class DriveFolderMissing(DriveError):  # noqa: N818
    """The stored folder was deleted or trashed."""


class DriveQuotaFull(DriveError):  # noqa: N818
    """The Drive has no room for the file."""


@dataclass(frozen=True)
class DeviceCode:
    user_code: str
    verification_url: str
    # The secret half: only ever held by the api process (`service.PendingStore`).
    # Kept out of repr so it cannot reach a log through a stray format string.
    device_code: str
    # Seconds, as Google sends them: relative, so no clock has to agree with Google's.
    interval: int
    expires_in: int

    def __repr__(self) -> str:
        return f"DeviceCode(user_code={self.user_code!r}, interval={self.interval})"


@dataclass(frozen=True)
class Tokens:
    refresh_token: str

    def __repr__(self) -> str:
        return "Tokens(refresh_token=<redacted>)"


@dataclass(frozen=True)
class Pending:
    pass


@dataclass(frozen=True)
class SlowDown:
    pass


@dataclass(frozen=True)
class Denied:
    pass


@dataclass(frozen=True)
class Expired:
    pass


PollOutcome = Tokens | Pending | SlowDown | Denied | Expired


@dataclass(frozen=True)
class DriveFolder:
    id: str
    name: str
    url: str


@dataclass(frozen=True)
class DriveFile:
    id: str
    name: str
    size: int | None
    created: datetime | None


class DriveProvider(Protocol):
    async def start_device_flow(self) -> DeviceCode: ...

    async def poll_device_flow(self, device_code: str) -> PollOutcome: ...

    async def account_email(self) -> str | None: ...

    async def create_folder(self, name: str) -> DriveFolder: ...

    async def folder_info(self, folder_id: str) -> DriveFolder | None: ...

    async def upload(self, folder_id: str, name: str, path: Path) -> DriveFile: ...

    async def list_files(self, folder_id: str) -> list[DriveFile]: ...

    async def delete(self, file_id: str) -> None: ...

    async def revoke(self) -> None: ...

    async def aclose(self) -> None: ...
