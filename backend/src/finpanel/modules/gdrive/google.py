"""The Google adapter: the only module that knows Google's URLs, field names and errors.

The connection is OAuth 2.0 device authorization (RFC 8628, Google's "TVs and Limited Input
devices" client), and the folder and files go through Drive v3. Uploads are resumable and sent
in chunks read from disk, so a backup never sits whole in memory, and a dropped connection
resumes from the offset Google reports. No exception message ever quotes a response body: a
body can carry the account's email or file names, and these messages reach logs.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import math
import re
import time
from collections.abc import Awaitable, Callable
from datetime import datetime
from pathlib import Path
from typing import Any, BinaryIO
from urllib.parse import urlsplit

import httpx

from finpanel.core.http import request
from finpanel.modules.gdrive.provider import (
    Denied,
    DeviceCode,
    DriveApiDisabled,
    DriveAuthRevoked,
    DriveClientRejected,
    DriveError,
    DriveFile,
    DriveFolder,
    DriveFolderMissing,
    DriveQuotaFull,
    DriveRefused,
    DriveUnreachable,
    Expired,
    Pending,
    PollOutcome,
    SlowDown,
    Tokens,
)

GOOGLE_HOSTS = ("oauth2.googleapis.com", "www.googleapis.com")


class _QuietGoogleRequests(logging.Filter):
    """httpx logs every request line at INFO. A resumable-upload session URL is a bearer
    capability (chunk PUTs carry no token) and Drive ids ride in paths, so drop these lines."""

    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        return not any(host in message for host in GOOGLE_HOSTS)


# addFilter ignores a filter it already holds, so re-importing this module adds nothing.
_QUIET = _QuietGoogleRequests()
logging.getLogger("httpx").addFilter(_QUIET)
logging.getLogger("httpcore").addFilter(_QUIET)

OAUTH_BASE = "https://oauth2.googleapis.com"
DRIVE_BASE = "https://www.googleapis.com/drive/v3"
UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"
SCOPE = "https://www.googleapis.com/auth/drive.file"
DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code"
FOLDER_MIME = "application/vnd.google-apps.folder"
DEFAULT_VERIFICATION_URL = "https://www.google.com/device"
# Resumable uploads take chunks in multiples of 256 KiB, the last one excepted.
CHUNK = 8 * 256 * 1024
_TIMEOUT = httpx.Timeout(60.0, connect=10.0)
# One call in all, and its decoded answer (httpx's timeout is per read, and it inflates gzip
# whole). A chunk's PUT carries 2 MB up, so it gets longer.
_DEADLINE_S = 60.0
_CHUNK_DEADLINE_S = 600.0
_MAX_BODY_BYTES = 5_000_000
# 1,000 files a page: retention never needs more than this many pages.
_MAX_LIST_PAGES = 50
# Failed tries in a row (a dropped connection, a 5xx) before an upload gives up for this run.
_RESUME_TRIES = 3
# A request Google timed out (408) or a 5xx: worth another try.
_RETRY_STATUSES = (408, 500, 502, 503, 504)
# Seconds to wait before each retry of a failed chunk: 1, 2, 4.
_BACKOFF_S = (1.0, 2.0, 4.0)
_RATE_LIMIT_WAIT_S = 2.0
_RATE_LIMIT_REASONS = {"rateLimitExceeded", "userRateLimitExceeded"}
# Limits that lift by themselves (a rate, or the project's daily quota): unreachable, so a
# failed upload is tried again later. Not "storageQuotaExceeded", a full Drive, which stays.
_PASSING_LIMIT_REASONS = _RATE_LIMIT_REASONS | {"dailyLimitExceeded", "quotaExceeded"}
# Rounds in a row without the confirmed offset moving forward before an upload gives up.
_STALL_TRIES = 3
# Fetch a new access token a minute before Google says the old one ends.
_TOKEN_MARGIN_S = 60
# Drive ids are URL-safe; anything else never reaches a query or a path.
_ID = re.compile(r"[A-Za-z0-9_-]{1,200}")
_ERROR_CODE = re.compile(r"[a-z_]{1,64}")
_REASON_CODE = re.compile(r"[A-Za-z_]{1,64}")
# A project whose Drive API is turned off: "accessNotConfigured" (errors), "SERVICE_DISABLED"
# (details).
_API_OFF_REASONS = {"accessNotConfigured", "SERVICE_DISABLED"}
_RANGE = re.compile(r"bytes=0-([0-9]+)")
_POLL: dict[str, PollOutcome] = {
    "authorization_pending": Pending(),
    "slow_down": SlowDown(),
    "access_denied": Denied(),
    "expired_token": Expired(),
}


def _json(response: httpx.Response) -> dict[str, Any]:
    try:
        body = response.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


def _reasons(response: httpx.Response) -> set[str]:
    """Drive's own error reasons ("storageQuotaExceeded"), from `errors` and from the newer
    `details` (ErrorInfo's "SERVICE_DISABLED"), never its message. Only names shaped like a
    reason code are kept, so one can go in an exception message."""
    error = _json(response).get("error")
    if not isinstance(error, dict):
        return set()
    found: set[str] = set()
    for field in ("errors", "details"):
        entries = error.get(field)
        if isinstance(entries, list):
            found.update(
                e["reason"]
                for e in entries
                if isinstance(e, dict)
                and isinstance(e.get("reason"), str)
                and _REASON_CODE.fullmatch(e["reason"])
            )
    return found


def _is_rate_limited(response: httpx.Response) -> bool:
    return response.status_code == 429 or (
        response.status_code == 403 and bool(_reasons(response) & _RATE_LIMIT_REASONS)
    )


def _read_chunk(f: BinaryIO, offset: int) -> bytes:
    f.seek(offset)
    return f.read(CHUNK)


def _checked_id(value: str) -> str:
    if not _ID.fullmatch(value):
        raise DriveFolderMissing("not a Drive id")
    return value


def _created(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _whole(value: Any, low: int, high: int) -> int:
    """A whole number from low to high, from a JSON number or a numeric string; ValueError for
    anything else (JSON's 1e400 is a float infinity, a 400-digit integer no clock reaches)."""
    if isinstance(value, str) and value.isascii() and value.isdigit() and len(value) <= 12:
        value = int(value)
    elif isinstance(value, float) and math.isfinite(value) and value.is_integer():
        value = int(value)
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise ValueError("not a whole number in range")
    return value


def _file(body: dict[str, Any]) -> DriveFile:
    size = body.get("size")
    try:
        size = _whole(size, 0, 10**15)
    except ValueError:
        size = None
    return DriveFile(
        id=str(body.get("id") or ""),
        name=str(body.get("name") or ""),
        size=size,
        created=_created(body.get("createdTime")),
    )


def _folder(body: dict[str, Any]) -> DriveFolder:
    folder_id = str(body.get("id") or "")
    link = body.get("webViewLink")
    return DriveFolder(
        id=folder_id,
        name=str(body.get("name") or ""),
        url=link
        if isinstance(link, str) and link.startswith("https://")
        else f"https://drive.google.com/drive/folders/{folder_id}",
    )


def _content_range(offset: int, length: int, size: int) -> str:
    return f"bytes {offset}-{offset + length - 1}/{size}" if length else f"bytes */{size}"


def _next_offset(response: httpx.Response) -> int:
    match = _RANGE.fullmatch(response.headers.get("Range", ""))
    return int(match.group(1)) + 1 if match else 0


def _verification_page(value: object) -> str:
    """The page the person opens to approve: Google's own https site, else its usual page."""
    url = str(value) if value else ""
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return DEFAULT_VERIFICATION_URL
    ok = (
        parts.scheme == "https"
        and parts.hostname in ("www.google.com", "google.com")
        and port in (None, 443)
        and not parts.username
    )
    return url if ok else DEFAULT_VERIFICATION_URL


class GoogleDriveProvider:
    """A `DriveProvider` backed by Google. A client the caller hands in (every test injects an
    `httpx.MockTransport` one) belongs to that caller and survives `aclose()`."""

    def __init__(
        self,
        client_id: str,
        client_secret: str,
        refresh_token: str | None = None,
        *,
        client: httpx.AsyncClient | None = None,
        oauth_base: str = OAUTH_BASE,
        drive_base: str = DRIVE_BASE,
        upload_base: str = UPLOAD_BASE,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._sleep = sleep
        self._client_id = client_id
        self._client_secret = client_secret
        self._refresh = refresh_token
        self._owns_client = client is None
        self._client = client or httpx.AsyncClient(timeout=_TIMEOUT)
        self._oauth = oauth_base.rstrip("/")
        self._drive = drive_base.rstrip("/")
        self._upload = upload_base.rstrip("/")
        self._access: str | None = None
        self._access_until = 0.0

    def __repr__(self) -> str:
        return "GoogleDriveProvider(<credentials redacted>)"

    async def aclose(self) -> None:
        if self._owns_client:
            await self._client.aclose()

    # --- OAuth ---------------------------------------------------------------------------

    async def _token_call(self, path: str, data: dict[str, str]) -> tuple[int, dict[str, Any]]:
        try:
            response = await request(
                self._client,
                "POST",
                f"{self._oauth}{path}",
                max_bytes=_MAX_BODY_BYTES,
                deadline=_DEADLINE_S,
                data=data,
            )
        except httpx.HTTPError as exc:
            raise DriveUnreachable("Could not reach Google") from exc
        return response.status_code, _json(response)

    @staticmethod
    def _oauth_error(status: int, body: dict[str, Any]) -> DriveError:
        error = body.get("error")
        code = error if isinstance(error, str) and _ERROR_CODE.fullmatch(error) else None
        if code in ("invalid_client", "unauthorized_client"):
            return DriveClientRejected("Google rejected the OAuth client")
        if code == "invalid_grant":
            return DriveAuthRevoked("Google no longer accepts finpanel's authorisation")
        suffix = f" ({code})" if code else ""
        if status >= 500 or status in (408, 429):
            return DriveUnreachable(f"Google answered {status}{suffix}")
        return DriveRefused(f"Google answered {status}{suffix}")

    def _remember(self, access: str, expires_in: Any) -> None:
        try:
            seconds = _whole(expires_in, 0, 86400) if isinstance(expires_in, int) else 3600
        except ValueError:
            seconds = 3600
        self._access = access
        self._access_until = time.monotonic() + max(seconds - _TOKEN_MARGIN_S, 0)

    async def start_device_flow(self) -> DeviceCode:
        status, body = await self._token_call(
            "/device/code", {"client_id": self._client_id, "scope": SCOPE}
        )
        if status >= 400:
            raise self._oauth_error(status, body)
        try:
            return DeviceCode(
                user_code=str(body["user_code"]),
                verification_url=_verification_page(
                    body.get("verification_url") or body.get("verification_uri")
                ),
                device_code=str(body["device_code"]),
                interval=_whole(body.get("interval", 5), 1, 300),
                expires_in=_whole(body["expires_in"], 1, 86400),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise DriveUnreachable("Google sent an unreadable device code") from exc

    async def poll_device_flow(self, device_code: str) -> PollOutcome:
        status, body = await self._token_call(
            "/token",
            {
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "device_code": device_code,
                "grant_type": DEVICE_GRANT,
            },
        )
        if status < 400:
            refresh, access = body.get("refresh_token"), body.get("access_token")
            if not isinstance(refresh, str) or not isinstance(access, str):
                raise DriveUnreachable("Google sent no refresh token")
            self._refresh = refresh
            self._remember(access, body.get("expires_in"))
            return Tokens(refresh_token=refresh)
        outcome = _POLL.get(str(body.get("error")))
        if outcome is not None:
            return outcome
        if body.get("error") == "invalid_grant":
            # Google answers a malformed, used or lapsed device code with invalid_grant;
            # while polling that is the code, not a revoked authorisation.
            return Expired()
        raise self._oauth_error(status, body)

    async def _access_token(self) -> str:
        if self._access is not None and time.monotonic() < self._access_until:
            return self._access
        if not self._refresh:
            raise DriveAuthRevoked("finpanel holds no Google authorisation")
        status, body = await self._token_call(
            "/token",
            {
                "client_id": self._client_id,
                "client_secret": self._client_secret,
                "refresh_token": self._refresh,
                "grant_type": "refresh_token",
            },
        )
        if status >= 400:
            raise self._oauth_error(status, body)
        access = body.get("access_token")
        if not isinstance(access, str):
            raise DriveUnreachable("Google sent no access token")
        self._remember(access, body.get("expires_in"))
        return access

    async def revoke(self) -> None:
        """Best effort: disconnecting must work while Google is unreachable too."""
        if not self._refresh:
            return
        with contextlib.suppress(httpx.HTTPError):
            await request(
                self._client,
                "POST",
                f"{self._oauth}/revoke",
                max_bytes=_MAX_BODY_BYTES,
                deadline=_DEADLINE_S,
                data={"token": self._refresh},
            )

    # --- Drive -------------------------------------------------------------------------

    async def _api(
        self,
        method: str,
        url: str,
        *,
        params: dict[str, str] | None = None,
        json: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        """A Drive call with the bearer token. A 401 (the token ended between two calls, say
        in the middle of retention) fetches a new token once and tries again. A second 401
        means the authorisation is gone."""
        refreshed = rate_limited = False
        while True:
            token = await self._access_token()
            try:
                response = await request(
                    self._client,
                    method,
                    url,
                    max_bytes=_MAX_BODY_BYTES,
                    deadline=_DEADLINE_S,
                    params=params,
                    json=json,
                    headers={**(headers or {}), "Authorization": f"Bearer {token}"},
                )
            except httpx.HTTPError as exc:
                raise DriveUnreachable("Could not reach Google Drive") from exc
            if response.status_code == 401:
                if refreshed:
                    raise DriveAuthRevoked("Google Drive refused finpanel's token")
                refreshed = True
                self._access = None
                continue
            if _is_rate_limited(response) and not rate_limited:
                rate_limited = True
                await self._sleep(_RATE_LIMIT_WAIT_S)
                continue
            return response

    @staticmethod
    def _drive_error(response: httpx.Response, *, folder: bool) -> DriveError:
        """Only a 5xx, a timeout or a limit that lifts by itself is worth retrying; any other
        refusal stays until someone changes something."""
        status = response.status_code
        reasons = _reasons(response)
        if "storageQuotaExceeded" in reasons:
            return DriveQuotaFull("Google Drive is full")
        if status == 404 and folder:
            return DriveFolderMissing("The backup folder is gone")
        if status == 403 and reasons & _API_OFF_REASONS:
            return DriveApiDisabled("The Google Drive API is turned off in the Cloud project")
        if status >= 500 or status == 408 or _is_rate_limited(response):
            return DriveUnreachable(f"Google Drive answered {status}")
        if reasons & _PASSING_LIMIT_REASONS:
            return DriveUnreachable(
                f"Google Drive answered {status} ({', '.join(sorted(reasons))})"
            )
        named = f" ({', '.join(sorted(reasons))})" if reasons else ""
        return DriveRefused(f"Google Drive answered {status}{named}")

    async def account_email(self) -> str | None:
        r = await self._api("GET", f"{self._drive}/about", params={"fields": "user(emailAddress)"})
        if r.status_code != 200:
            raise self._drive_error(r, folder=False)
        user = _json(r).get("user")
        email = user.get("emailAddress") if isinstance(user, dict) else None
        return email if isinstance(email, str) and email else None

    async def create_folder(self, name: str) -> DriveFolder:
        r = await self._api(
            "POST",
            f"{self._drive}/files",
            params={"fields": "id,name,webViewLink"},
            json={"name": name, "mimeType": FOLDER_MIME},
        )
        if r.status_code != 200:
            raise self._drive_error(r, folder=False)
        folder = _folder(_json(r))
        if not _ID.fullmatch(folder.id):
            raise DriveUnreachable("Google Drive sent no folder id")
        return folder

    async def folder_info(self, folder_id: str) -> DriveFolder | None:
        r = await self._api(
            "GET",
            f"{self._drive}/files/{_checked_id(folder_id)}",
            params={"fields": "id,name,trashed,webViewLink"},
        )
        if r.status_code == 404:
            return None
        if r.status_code != 200:
            raise self._drive_error(r, folder=False)
        body = _json(r)
        return None if body.get("trashed") is True else _folder(body)

    async def _open_session(self, folder_id: str, name: str, size: int) -> str:
        r = await self._api(
            "POST",
            f"{self._upload}/files",
            params={"uploadType": "resumable", "fields": "id,name,size,createdTime"},
            json={"name": name, "parents": [_checked_id(folder_id)]},
            headers={
                "X-Upload-Content-Type": "application/octet-stream",
                "X-Upload-Content-Length": str(size),
            },
        )
        if r.status_code != 200:
            raise self._drive_error(r, folder=True)
        session = r.headers.get("Location")
        if not session:
            raise DriveUnreachable("Google Drive did not open an upload")
        # The backup's chunks go wherever this names: only an https URL on the upload host.
        if not self._on_upload_host(session):
            raise DriveUnreachable("Google Drive named an upload address finpanel won't use")
        return str(session)

    def _on_upload_host(self, url: str) -> bool:
        try:
            parts, expected = urlsplit(url), urlsplit(self._upload)
            port = parts.port
        except ValueError:
            return False
        return (
            parts.scheme == "https"
            and parts.hostname is not None
            and parts.hostname == expected.hostname
            and port in (None, 443)
            and not parts.username
            and not parts.password
        )

    async def upload(self, folder_id: str, name: str, path: Path) -> DriveFile:
        size = (await asyncio.to_thread(path.stat)).st_size
        session = await self._open_session(folder_id, name, size)
        offset = failures = stalls = 0
        restarted = rate_limited = False
        with path.open("rb") as f:
            while True:
                answer: httpx.Response | None
                try:
                    if failures:
                        # After a failed try, ask Google how much it kept.
                        answer = await request(
                            self._client,
                            "PUT",
                            session,
                            max_bytes=_MAX_BODY_BYTES,
                            deadline=_DEADLINE_S,
                            content=b"",
                            headers={"Content-Range": f"bytes */{size}"},
                        )
                    else:
                        chunk = await asyncio.to_thread(_read_chunk, f, offset)
                        if size and not chunk:
                            raise DriveUnreachable("The backup file changed during the upload")
                        answer = await request(
                            self._client,
                            "PUT",
                            session,
                            max_bytes=_MAX_BODY_BYTES,
                            deadline=_CHUNK_DEADLINE_S,
                            content=chunk,
                            headers={"Content-Range": _content_range(offset, len(chunk), size)},
                        )
                except httpx.HTTPError:
                    answer = None
                if answer is None or answer.status_code in _RETRY_STATUSES:
                    if failures >= len(_BACKOFF_S):
                        raise DriveUnreachable("The upload to Google Drive kept failing")
                    await self._sleep(_BACKOFF_S[failures])
                    failures += 1
                    continue
                if _is_rate_limited(answer):
                    if rate_limited:
                        raise DriveUnreachable("Google Drive is rate limiting the upload")
                    rate_limited = True
                    await self._sleep(_RATE_LIMIT_WAIT_S)
                    continue
                if answer.status_code in (200, 201):
                    return _file(_json(answer))
                if answer.status_code == 308:
                    failures = 0
                    new_offset = _next_offset(answer)
                    stalls = 0 if new_offset > offset else stalls + 1
                    if stalls >= _STALL_TRIES:
                        raise DriveUnreachable("The upload to Google Drive stopped advancing")
                    offset = new_offset
                    continue
                if answer.status_code == 404:
                    # The upload session expired: begin again once, from the first byte.
                    if restarted:
                        raise DriveUnreachable("The Google Drive upload session expired twice")
                    restarted = True
                    session = await self._open_session(folder_id, name, size)
                    offset = failures = stalls = 0
                    continue
                raise self._drive_error(answer, folder=False)

    async def list_files(self, folder_id: str) -> list[DriveFile]:
        query = f"'{_checked_id(folder_id)}' in parents and trashed = false"
        files: list[DriveFile] = []
        page: str | None = None
        for _ in range(_MAX_LIST_PAGES):
            params = {
                "q": query,
                "fields": "nextPageToken,files(id,name,size,createdTime)",
                "pageSize": "1000",
                "spaces": "drive",
            }
            if page:
                params["pageToken"] = page
            r = await self._api("GET", f"{self._drive}/files", params=params)
            if r.status_code != 200:
                raise self._drive_error(r, folder=True)
            body = _json(r)
            entries = body.get("files")
            if isinstance(entries, list):
                files.extend(_file(e) for e in entries if isinstance(e, dict))
            token = body.get("nextPageToken")
            if not isinstance(token, str) or not token:
                return files
            page = token
        raise DriveUnreachable("Google Drive kept listing more pages")

    async def delete(self, file_id: str) -> None:
        r = await self._api("DELETE", f"{self._drive}/files/{_checked_id(file_id)}")
        if r.status_code in (200, 204, 404):
            return
        raise self._drive_error(r, folder=False)
