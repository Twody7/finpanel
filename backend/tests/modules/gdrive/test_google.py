from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest

from finpanel.modules.gdrive.google import CHUNK, SCOPE, GoogleDriveProvider
from finpanel.modules.gdrive.provider import (
    Denied,
    DriveApiDisabled,
    DriveAuthRevoked,
    DriveClientRejected,
    DriveFolderMissing,
    DriveQuotaFull,
    DriveRefused,
    DriveUnreachable,
    Expired,
    Pending,
    SlowDown,
    Tokens,
)

OAUTH = "https://oauth2.googleapis.com"
DRIVE = "https://www.googleapis.com/drive/v3"
UPLOAD = "https://www.googleapis.com/upload/drive/v3"
SESSION = "https://www.googleapis.com/upload/drive/v3/files?upload_id=invented"


def _form(request: httpx.Request) -> dict[str, str]:
    return {k: v[0] for k, v in parse_qs(request.content.decode()).items()}


def _provider(
    handler: Any, refresh: str | None = "refresh-1", sleeps: list[float] | None = None
) -> GoogleDriveProvider:
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

    async def sleep(seconds: float) -> None:
        if sleeps is not None:
            sleeps.append(seconds)

    return GoogleDriveProvider("client-1", "secret-1", refresh, client=client, sleep=sleep)


def _token(access: str = "access-1") -> httpx.Response:
    return httpx.Response(200, json={"access_token": access, "expires_in": 3599})


async def test_the_device_flow_asks_for_drive_file_only_and_reads_the_code() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == f"{OAUTH}/device/code"
        seen.update(_form(request))
        return httpx.Response(
            200,
            json={
                "device_code": "dev-1",
                "user_code": "ABCD-EFGH",
                "verification_url": "https://www.google.com/device",
                "expires_in": 1800,
                "interval": 5,
            },
        )

    code = await _provider(handler, refresh=None).start_device_flow()
    assert seen == {"client_id": "client-1", "scope": SCOPE}
    assert SCOPE == "https://www.googleapis.com/auth/drive.file"
    assert (code.user_code, code.device_code, code.interval, code.expires_in) == (
        "ABCD-EFGH",
        "dev-1",
        5,
        1800,
    )


@pytest.mark.parametrize(
    ("status", "error", "expected"),
    [
        (428, "authorization_pending", Pending()),
        (403, "slow_down", SlowDown()),
        (403, "access_denied", Denied()),
        (400, "expired_token", Expired()),
    ],
)
async def test_each_poll_answer_maps_to_its_outcome(
    status: int, error: str, expected: object
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        form = _form(request)
        assert form["grant_type"] == "urn:ietf:params:oauth:grant-type:device_code"
        assert form["device_code"] == "dev-1"
        return httpx.Response(status, json={"error": error})

    assert await _provider(handler, refresh=None).poll_device_flow("dev-1") == expected


async def test_an_approved_code_yields_the_refresh_token_and_its_access_token_is_used() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}")
        if request.url.path == "/token":
            return httpx.Response(
                200,
                json={"access_token": "access-9", "refresh_token": "refresh-9", "expires_in": 3599},
            )
        assert request.headers["Authorization"] == "Bearer access-9"
        return httpx.Response(200, json={"user": {"emailAddress": "person@example.com"}})

    provider = _provider(handler, refresh=None)
    assert await provider.poll_device_flow("dev-1") == Tokens(refresh_token="refresh-9")
    assert await provider.account_email() == "person@example.com"
    assert calls == ["POST /token", "GET /drive/v3/about"]


async def test_a_rejected_client_is_told_apart_from_a_revoked_grant() -> None:
    def rejected(_: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": "invalid_client"})

    def revoked(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "invalid_grant"})

    with pytest.raises(DriveClientRejected):
        await _provider(rejected, refresh=None).start_device_flow()
    with pytest.raises(DriveAuthRevoked):
        await _provider(revoked).account_email()


async def test_a_401_between_calls_refreshes_once_and_retries() -> None:
    """Review Focus 5: an access token that expires mid-retention costs one refresh."""
    tokens = iter(["access-1", "access-2"])
    deletes: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            assert _form(request)["grant_type"] == "refresh_token"
            return _token(next(tokens))
        deletes.append(request.headers["Authorization"])
        if request.headers["Authorization"] == "Bearer access-1" and len(deletes) == 2:
            return httpx.Response(401, json={"error": {"code": 401}})
        return httpx.Response(204)

    provider = _provider(handler)
    await provider.delete("file-1")
    await provider.delete("file-2")
    assert deletes == ["Bearer access-1", "Bearer access-1", "Bearer access-2"]


async def test_a_second_401_means_the_grant_is_gone() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        return httpx.Response(401)

    with pytest.raises(DriveAuthRevoked):
        await _provider(handler).delete("file-1")


async def test_a_full_drive_refuses_the_upload_as_quota(tmp_path: Path) -> None:
    path = tmp_path / "b.sql.enc"
    path.write_bytes(b"x" * 10)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        body = {"error": {"errors": [{"reason": "storageQuotaExceeded"}], "code": 403}}
        return httpx.Response(403, json=body)

    with pytest.raises(DriveQuotaFull):
        await _provider(handler).upload("folder-1", "b.sql.enc", path)


async def test_a_deleted_or_trashed_folder_reads_as_gone() -> None:
    answers = iter(
        [
            httpx.Response(404, json={"error": {"code": 404}}),
            httpx.Response(200, json={"id": "folder-1", "name": "x", "trashed": True}),
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return _token() if request.url.path == "/token" else next(answers)

    provider = _provider(handler)
    assert await provider.folder_info("folder-1") is None
    assert await provider.folder_info("folder-1") is None


async def test_an_upload_cut_off_mid_file_resumes_where_google_got_to(tmp_path: Path) -> None:
    """Review Focus 4: the second chunk's connection drops; Google kept the first chunk."""
    data = bytes(range(256)) * ((CHUNK + 1000) // 256 + 1)
    data = data[: CHUNK + 1000]
    path = tmp_path / "finpanel-auto-20261019-030000-000001.sql.enc"
    path.write_bytes(data)
    received = bytearray()
    dropped = {"done": False}
    log: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            meta = json.loads(request.content)
            assert meta == {"name": path.name, "parents": ["folder-1"]}
            assert request.url.params["uploadType"] == "resumable"
            assert request.headers["X-Upload-Content-Length"] == str(len(data))
            return httpx.Response(200, headers={"Location": SESSION})
        rng = request.headers["Content-Range"]
        log.append(rng)
        if rng == f"bytes */{len(data)}":
            return httpx.Response(308, headers={"Range": f"bytes=0-{len(received) - 1}"})
        start = int(rng.split(" ")[1].split("-")[0])
        if start == CHUNK and not dropped["done"]:
            dropped["done"] = True
            raise httpx.ConnectError("connection dropped", request=request)
        assert start == len(received)
        received.extend(request.content)
        if len(received) < len(data):
            return httpx.Response(308, headers={"Range": f"bytes=0-{len(received) - 1}"})
        return httpx.Response(200, json={"id": "file-1", "name": path.name, "size": str(len(data))})

    out = await _provider(handler).upload("folder-1", path.name, path)
    assert (out.id, out.name, out.size) == ("file-1", path.name, len(data))
    assert bytes(received) == data
    assert log == [
        f"bytes 0-{CHUNK - 1}/{len(data)}",
        f"bytes {CHUNK}-{len(data) - 1}/{len(data)}",
        f"bytes */{len(data)}",
        f"bytes {CHUNK}-{len(data) - 1}/{len(data)}",
    ]


async def test_an_upload_that_keeps_failing_gives_up_without_a_file(tmp_path: Path) -> None:
    path = tmp_path / "b.sql.enc"
    path.write_bytes(b"x" * 10)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        raise httpx.ConnectError("down", request=request)

    with pytest.raises(DriveUnreachable):
        await _provider(handler).upload("folder-1", "b.sql.enc", path)


async def test_listing_follows_every_page_of_the_folder() -> None:
    pages = {
        None: {"files": [{"id": "a", "name": "one", "size": "3"}], "nextPageToken": "p2"},
        "p2": {"files": [{"id": "b", "name": "two", "createdTime": "2026-10-19T03:00:00Z"}]},
    }

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        assert request.url.params["q"] == "'folder-1' in parents and trashed = false"
        return httpx.Response(200, json=pages[request.url.params.get("pageToken")])

    files = await _provider(handler).list_files("folder-1")
    assert [(f.id, f.name, f.size) for f in files] == [("a", "one", 3), ("b", "two", None)]
    assert files[1].created is not None


async def test_a_folder_id_that_isnt_one_never_reaches_a_query() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        raise AssertionError("no request expected")

    with pytest.raises(DriveFolderMissing):
        await _provider(handler).list_files("x' or name contains '")


async def test_no_response_body_ever_reaches_an_error_message() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        return httpx.Response(500, text="person@example.com finpanel-auto-secret-name")

    with pytest.raises(DriveUnreachable) as caught:
        await _provider(handler).account_email()
    assert "example.com" not in str(caught.value) and "secret" not in str(caught.value)


def _small_file(tmp_path: Path, size: int = 10) -> Path:
    path = tmp_path / "b.sql.enc"
    path.write_bytes(b"x" * size)
    return path


async def test_the_upload_session_url_and_tokens_never_reach_the_logs(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    import finpanel.modules.gdrive.google  # noqa: F401  (installs the quiet filter)

    path = _small_file(tmp_path)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token("access-secret-1")
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        return httpx.Response(200, json={"id": "file-1", "name": "b", "size": "10"})

    with caplog.at_level(logging.DEBUG):
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        provider = GoogleDriveProvider("client-1", "secret-1", "refresh-1", client=client)
        await provider.upload("folder-1", "b.sql.enc", path)
    text = caplog.text
    assert "invented" not in text and "upload_id" not in text
    assert "access-secret-1" not in text and "refresh-1" not in text


async def test_a_308_that_never_advances_gives_up(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    puts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        puts.append(request.headers["Content-Range"])
        return httpx.Response(308)

    with pytest.raises(DriveUnreachable):
        await _provider(handler).upload("folder-1", "b.sql.enc", path)
    assert len(puts) < 10


async def test_a_file_that_shrinks_mid_upload_gives_up(tmp_path: Path) -> None:
    path = _small_file(tmp_path, CHUNK + 100)
    puts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        puts.append(request.headers["Content-Range"])
        path.write_bytes(b"x")  # truncated after the first chunk went out
        return httpx.Response(308, headers={"Range": f"bytes=0-{CHUNK - 1}"})

    with pytest.raises(DriveUnreachable):
        await _provider(handler).upload("folder-1", "b.sql.enc", path)
    assert len(puts) < 10


async def test_retries_back_off_1_2_4_seconds_then_give_up(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        return httpx.Response(503)

    with pytest.raises(DriveUnreachable):
        await _provider(handler, sleeps=sleeps).upload("folder-1", "b.sql.enc", path)
    assert sleeps == [1, 2, 4]


async def test_a_5xx_on_a_chunk_is_retried_and_the_upload_completes(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    answers = iter([503, "status", 200])
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        seen.append(request.headers["Content-Range"])
        step = next(answers)
        if step == 503:
            return httpx.Response(503)
        if step == "status":
            return httpx.Response(308)  # Google kept nothing: no Range header
        return httpx.Response(200, json={"id": "f", "name": "b", "size": "10"})

    out = await _provider(handler).upload("folder-1", "b.sql.enc", path)
    assert out.id == "f"
    assert seen == ["bytes 0-9/10", "bytes */10", "bytes 0-9/10"]


@pytest.mark.parametrize(
    "limited",
    [
        httpx.Response(429),
        httpx.Response(
            403, json={"error": {"errors": [{"reason": "userRateLimitExceeded"}], "code": 403}}
        ),
    ],
)
async def test_a_rate_limit_is_retried_once(tmp_path: Path, limited: httpx.Response) -> None:
    path = _small_file(tmp_path)
    puts = {"n": 0}
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        puts["n"] += 1
        if puts["n"] == 1:
            return limited
        return httpx.Response(200, json={"id": "f", "name": "b", "size": "10"})

    out = await _provider(handler, sleeps=sleeps).upload("folder-1", "b.sql.enc", path)
    assert out.id == "f" and puts["n"] == 2 and len(sleeps) == 1


async def test_a_second_rate_limit_is_not_retried_again(tmp_path: Path) -> None:
    path = _small_file(tmp_path)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        return httpx.Response(429)

    with pytest.raises(DriveUnreachable):
        await _provider(handler).upload("folder-1", "b.sql.enc", path)


async def test_an_expired_upload_session_restarts_once(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    sessions: list[int] = []
    other = SESSION + "-2"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            sessions.append(1)
            return httpx.Response(
                200, headers={"Location": SESSION if len(sessions) == 1 else other}
            )
        if str(request.url) == SESSION:
            return httpx.Response(404)
        return httpx.Response(200, json={"id": "f", "name": "b", "size": "10"})

    out = await _provider(handler).upload("folder-1", "b.sql.enc", path)
    assert out.id == "f" and len(sessions) == 2


async def test_a_session_that_expires_twice_is_unreachable_never_folder_missing(
    tmp_path: Path,
) -> None:
    path = _small_file(tmp_path)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        return httpx.Response(404)

    with pytest.raises(DriveUnreachable) as caught:
        await _provider(handler).upload("folder-1", "b.sql.enc", path)
    assert not isinstance(caught.value, DriveFolderMissing)


async def test_a_308_without_a_range_means_nothing_was_kept(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    puts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        puts.append(request.headers["Content-Range"])
        if len(puts) == 1:
            return httpx.Response(308)
        return httpx.Response(200, json={"id": "f", "name": "b", "size": "10"})

    await _provider(handler).upload("folder-1", "b.sql.enc", path)
    assert puts == ["bytes 0-9/10", "bytes 0-9/10"]


async def test_the_quota_upload_starts_with_the_resumable_request_shape(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        seen.append(request)
        body = {"error": {"errors": [{"reason": "storageQuotaExceeded"}], "code": 403}}
        return httpx.Response(403, json=body)

    with pytest.raises(DriveQuotaFull):
        await _provider(handler).upload("folder-1", "b.sql.enc", path)
    request = seen[0]
    assert request.method == "POST" and request.url.path == "/upload/drive/v3/files"
    assert request.url.params["uploadType"] == "resumable"
    assert request.headers["Authorization"] == "Bearer access-1"
    assert json.loads(request.content) == {"name": "b.sql.enc", "parents": ["folder-1"]}


async def test_create_folder_sends_a_folder_mime_type() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        assert request.method == "POST" and request.url.path == "/drive/v3/files"
        assert request.url.params["fields"] == "id,name,webViewLink"
        assert json.loads(request.content) == {
            "name": "finpanel",
            "mimeType": "application/vnd.google-apps.folder",
        }
        return httpx.Response(200, json={"id": "folder-1", "name": "finpanel"})

    folder = await _provider(handler).create_folder("finpanel")
    assert folder.id == "folder-1"
    assert folder.url == "https://drive.google.com/drive/folders/folder-1"


async def test_listing_asks_for_only_the_fields_it_reads() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        assert request.url.params["fields"] == "nextPageToken,files(id,name,size,createdTime)"
        assert request.url.params["pageSize"] == "1000"
        return httpx.Response(200, json={"files": []})

    assert await _provider(handler).list_files("folder-1") == []


async def test_deleting_a_file_that_is_already_gone_is_fine() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        return httpx.Response(404)

    await _provider(handler).delete("file-1")


async def test_revoke_posts_the_refresh_token_and_never_fails() -> None:
    seen: list[dict[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/revoke"
        seen.append(_form(request))
        raise httpx.ConnectError("down", request=request)

    await _provider(handler).revoke()
    assert seen == [{"token": "refresh-1"}]
    await _provider(handler, refresh=None).revoke()
    assert len(seen) == 1


async def test_secrets_stay_out_of_repr() -> None:
    from finpanel.modules.gdrive.provider import DeviceCode

    provider = _provider(lambda _: httpx.Response(500), refresh="refresh-xyz")
    code = DeviceCode("ABCD-EFGH", "https://x", "device-xyz", 5, 1800)
    shown = repr(provider) + repr(code) + repr(Tokens("refresh-xyz"))
    for secret in ("secret-1", "refresh-xyz", "device-xyz", "client-1"):
        assert secret not in shown


async def test_a_device_code_that_google_calls_invalid_is_expired() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "invalid_grant"})

    assert await _provider(handler, refresh=None).poll_device_flow("dev-1") == Expired()


# Google's answer while the project's Drive API is turned off (guide step 2 skipped). Newer
# bodies carry SERVICE_DISABLED in `details`; older ones only accessNotConfigured in `errors`.
_API_OFF_BODIES = [
    {"error": {"code": 403, "errors": [{"reason": "accessNotConfigured"}]}},
    {
        "error": {
            "code": 403,
            "status": "PERMISSION_DENIED",
            "details": [
                {"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "SERVICE_DISABLED"}
            ],
        }
    },
]


def _drive_answers(status: int, body: dict[str, Any] | None = None) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        return httpx.Response(status, json=body or {"error": {"code": status}})

    return handler


@pytest.mark.parametrize("body", _API_OFF_BODIES)
async def test_a_drive_api_that_is_turned_off_is_told_apart(
    body: dict[str, Any], tmp_path: Path
) -> None:
    path = tmp_path / "b.sql.enc"
    path.write_bytes(b"x" * 10)
    provider = _provider(_drive_answers(403, body))
    with pytest.raises(DriveApiDisabled):
        await provider.account_email()
    with pytest.raises(DriveApiDisabled):
        await provider.create_folder("finpanel backups")
    with pytest.raises(DriveApiDisabled):
        await provider.list_files("folder-1")
    with pytest.raises(DriveApiDisabled):
        await provider.upload("folder-1", "b.sql.enc", path)


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (400, {"error": {"code": 400, "errors": [{"reason": "badRequest"}]}}),
        (403, {"error": {"code": 403, "errors": [{"reason": "insufficientFilePermissions"}]}}),
        (403, {"error": {"code": 403}}),
        (409, None),
    ],
)
async def test_any_other_lasting_refusal_is_not_called_unreachable(
    status: int, body: dict[str, Any] | None
) -> None:
    provider = _provider(_drive_answers(status, body))
    with pytest.raises(DriveRefused) as refused:
        await provider.account_email()
    assert not isinstance(refused.value, DriveUnreachable)
    assert str(status) in str(refused.value)
    with pytest.raises(DriveRefused):
        await provider.delete("file-1")


def _reason(status: int, reason: str) -> dict[str, Any]:
    return {"error": {"code": status, "errors": [{"reason": reason}]}}


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (500, None),
        (502, None),
        (503, None),
        (504, None),
        (429, None),
        # A request Google timed out, and the quotas and rate limits that lift by themselves:
        # unreachable, so a failed upload is tried again (offsite's backup.drive_retry).
        (408, None),
        (403, _reason(403, "dailyLimitExceeded")),
        (403, _reason(403, "quotaExceeded")),
        (403, _reason(403, "userRateLimitExceeded")),
        (403, _reason(403, "rateLimitExceeded")),
        (429, _reason(429, "quotaExceeded")),
    ],
)
async def test_a_server_error_a_timeout_or_a_lasting_limit_is_still_unreachable(
    status: int, body: dict[str, Any] | None
) -> None:
    sleeps: list[float] = []
    with pytest.raises(DriveUnreachable):
        await _provider(_drive_answers(status, body), sleeps=sleeps).account_email()
    with pytest.raises(DriveUnreachable):
        await _provider(_drive_answers(status, body), sleeps=sleeps).delete("file-1")


async def test_a_full_drive_is_not_mistaken_for_a_passing_quota() -> None:
    with pytest.raises(DriveQuotaFull):
        await _provider(_drive_answers(403, _reason(403, "storageQuotaExceeded"))).account_email()


async def test_a_408_on_a_chunk_is_retried_like_a_5xx(tmp_path: Path) -> None:
    path = _small_file(tmp_path)
    puts = {"n": 0}
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": SESSION})
        puts["n"] += 1
        if puts["n"] == 1:
            return httpx.Response(408)
        if request.headers["Content-Range"].startswith("bytes */"):
            return httpx.Response(308)  # Google kept nothing: no Range header
        return httpx.Response(200, json={"id": "f", "name": "b", "size": "10"})

    out = await _provider(handler, sleeps=sleeps).upload("folder-1", "b.sql.enc", path)
    assert out.id == "f" and sleeps == [1.0]


async def test_a_refusal_names_googles_reason_but_never_its_message() -> None:
    body = {
        "error": {
            "code": 403,
            "message": "person@example.com may not do this",
            "errors": [{"reason": "insufficientFilePermissions", "message": "secret words"}],
        }
    }
    with pytest.raises(DriveRefused) as refused:
        await _provider(_drive_answers(403, body)).account_email()
    assert "insufficientFilePermissions" in str(refused.value)
    assert "example.com" not in str(refused.value) and "secret" not in str(refused.value)


@pytest.mark.parametrize(
    ("status", "error", "expected"),
    [
        (400, "invalid_scope", DriveRefused),
        (400, None, DriveRefused),
        (500, None, DriveUnreachable),
        (503, "backend_error", DriveUnreachable),
        (429, None, DriveUnreachable),
        (408, None, DriveUnreachable),
    ],
)
async def test_an_oauth_refusal_is_lasting_and_a_server_error_is_not(
    status: int, error: str | None, expected: type[Exception]
) -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"error": error} if error else {})

    with pytest.raises(expected) as raised:
        await _provider(handler, refresh=None).start_device_flow()
    if expected is DriveRefused:
        assert not isinstance(raised.value, DriveUnreachable)


async def test_an_answer_too_large_once_decoded_is_unreachable() -> None:
    import gzip

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        payload = b'{"files": [], "pad": "' + b"0" * 60_000_000 + b'"}'
        return httpx.Response(
            200, content=gzip.compress(payload), headers={"Content-Encoding": "gzip"}
        )

    with pytest.raises(DriveUnreachable):
        await _provider(handler).list_files("folder-1")


async def test_a_listing_that_never_ends_stops() -> None:
    """Google handing back a next page forever kept the run listing for as long as it did."""
    pages: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        pages.append(request.url.params.get("pageToken", ""))
        return httpx.Response(200, json={"files": [], "nextPageToken": f"p{len(pages)}"})

    with pytest.raises(DriveUnreachable):
        await _provider(handler).list_files("folder-1")
    assert len(pages) == 50


@pytest.mark.parametrize(
    "location",
    [
        "http://www.googleapis.com/upload/drive/v3/files?upload_id=x",
        "https://db:5432/upload?upload_id=x",
        "http://169.254.169.254/latest/meta-data/",
        "https://attacker.example/upload?upload_id=x",
        "https://user@www.googleapis.com/upload/drive/v3/files?upload_id=x",
        "https://www.googleapis.com:8443/upload/drive/v3/files?upload_id=x",
        "/upload/drive/v3/files?upload_id=x",
    ],
)
async def test_an_upload_session_off_googles_https_host_is_never_used(
    tmp_path: Path, location: str
) -> None:
    """The backup's chunks are PUT to the session URL Google names in `Location`: only an
    https URL on its upload host is one (O-4)."""
    path = tmp_path / "finpanel-auto-x.sql.enc"
    path.write_bytes(b"data")
    puts: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        if request.method == "POST":
            return httpx.Response(200, headers={"Location": location})
        puts.append(str(request.url))
        return httpx.Response(200, json={"id": "file-1", "name": path.name, "size": "4"})

    with pytest.raises(DriveUnreachable):
        await _provider(handler).upload("folder-1", path.name, path)
    assert puts == []


@pytest.mark.parametrize(
    "url",
    ["javascript:alert(1)", "http://www.google.com/device", "https://phish.example/device"],
)
async def test_a_verification_page_off_googles_https_site_is_replaced(url: str) -> None:
    """The page is a link the person opens (O-5): only Google's own https page is one."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "device_code": "dev-1",
                "user_code": "ABCD-EFGH",
                "verification_url": url,
                "expires_in": 1800,
                "interval": 5,
            },
        )

    code = await _provider(handler, refresh=None).start_device_flow()
    assert code.verification_url == "https://www.google.com/device"


@pytest.mark.parametrize(
    ("interval", "expires_in"),
    [(b"1e400", b"1800"), (b"5", b"1e400"), (b"5", b"1" + b"0" * 400), (b"-1", b"1800")],
    ids=["interval-inf", "expiry-inf", "expiry-400-digits", "interval-negative"],
)
async def test_a_device_code_with_impossible_times_is_unreadable(
    interval: bytes, expires_in: bytes
) -> None:
    """int() of JSON's 1e400 raised OverflowError, past the handler (O-1)."""

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b'{"device_code": "dev-1", "user_code": "ABCD-EFGH", "interval": '
            + interval
            + b', "expires_in": '
            + expires_in
            + b"}",
        )

    with pytest.raises(DriveUnreachable):
        await _provider(handler, refresh=None).start_device_flow()


async def test_a_token_lifetime_no_clock_reaches_is_taken_as_an_hour() -> None:
    """A 400-digit expires_in overflowed the float clock (O-1)."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return httpx.Response(
                200, content=b'{"access_token": "a-1", "expires_in": 1' + b"0" * 400 + b"}"
            )
        return httpx.Response(200, json={"files": []})

    assert await _provider(handler).list_files("folder-1") == []


async def test_a_file_size_too_long_to_be_one_is_none() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/token":
            return _token()
        entry = {"id": "f1", "name": "x", "size": "9" * 5000}
        return httpx.Response(200, json={"files": [entry]})

    (found,) = await _provider(handler).list_files("folder-1")
    assert found.size is None
