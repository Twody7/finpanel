from __future__ import annotations

from datetime import UTC, datetime, timedelta

import httpx
from fastapi import FastAPI
from sqlalchemy import func, select, update

from finpanel.modules.backup import offsite
from finpanel.modules.gdrive import service as gdrive_service
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.models import Setting
from finpanel.modules.settings.service import SettingsService
from tests.modules.backup.conftest import add_run, store_raw
from tests.modules.gdrive.conftest import FakeDriveProvider, configure

NAME = "finpanel-auto-20261018-030000-000000.sql.enc"


async def _connected_days_ago(app: FastAPI, fake: FakeDriveProvider, days: int = 3) -> None:
    """A connection made `days` ago, before the runs each test adds."""
    await configure(app, connected=True, fake=fake)
    async with app.state.session_factory() as s:
        await s.execute(
            update(Setting)
            .where(Setting.key.in_((gdrive_service.REFRESH_TOKEN, gdrive_service.FOLDER_ID)))
            .values(updated_at=datetime.now(UTC) - timedelta(days=days))
        )
        await s.commit()


async def _newest_finished_at(app: FastAPI) -> datetime | None:
    async with app.state.session_factory() as s:
        return await s.scalar(select(func.max(JobRun.finished_at)))


async def _drive(client: httpx.AsyncClient) -> dict[str, object]:
    return dict((await client.get("/api/v1/backup/status")).json()["drive"])


async def test_without_drive_the_block_says_not_connected(logged_in: httpx.AsyncClient) -> None:
    assert await _drive(logged_in) == {
        "connected": False,
        "folder_name": None,
        "folder_url": None,
        "keep": 2,
        "last_file": None,
        "last_uploaded_at": None,
        "count": None,
        "error": None,
        "error_at": None,
        "error_during": None,
        "retry_at": None,
    }


async def test_the_last_upload_and_the_count_come_from_the_runs(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await _connected_days_ago(app, fake_drive)
    drive = {"status": "uploaded", "file": NAME, "count": 2, "deleted": [], "reason": None}
    await add_run(
        app,
        "success",
        created_ago=timedelta(hours=2),
        finished_ago=timedelta(hours=2),
        meta={"file": NAME, "size": 10, "drive": drive},
    )
    block = await _drive(logged_in)
    assert (block["connected"], block["last_file"], block["count"], block["error"]) == (
        True,
        NAME,
        2,
        None,
    )
    assert (block["error_at"], block["error_during"]) == (None, None)
    assert block["folder_url"] == "https://drive.google.com/drive/folders/folder1"


async def test_a_failure_after_an_upload_shows_its_reason_and_the_retry(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await _connected_days_ago(app, fake_drive)
    ok = {"status": "uploaded", "file": NAME, "count": 2, "deleted": [], "reason": None}
    later = "finpanel-auto-20261019-030000-000000.sql.enc"
    bad = {"status": "failed", "file": later, "reason": "unreachable"}
    day, hour = timedelta(days=1), timedelta(hours=1)
    await add_run(app, "success", created_ago=day, finished_ago=day, meta={"drive": ok})
    await add_run(app, "success", created_ago=hour, finished_ago=hour, meta={"drive": bad})
    # The record `offsite.send` leaves after an upload that couldn't reach Google.
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        await svc.set(
            offsite.PENDING_KEY,
            {"file": later, "failed_at": "2026-10-19T03:00:00+00:00", "attempts": 0},
            None,
        )
        await s.commit()
    block = await _drive(logged_in)
    assert (block["last_file"], block["error"]) == (NAME, "unreachable")
    assert block["retry_at"] == "2026-10-19T03:10:00Z"
    # The failed upload's run: when it ended, and that it was the upload that failed.
    assert block["error_during"] == "upload"
    assert datetime.fromisoformat(str(block["error_at"])) == await _newest_finished_at(app)


async def test_a_retention_failure_is_told_apart_from_a_failed_upload(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    """The backup arrived and only deleting the old ones failed: the same reason, at cleanup."""
    await _connected_days_ago(app, fake_drive)
    report = {
        "status": "uploaded",
        "file": NAME,
        "count": None,
        "deleted": [],
        "reason": "unreachable",
    }
    hour = timedelta(hours=1)
    await add_run(app, "success", created_ago=hour, finished_ago=hour, meta={"drive": report})
    block = await _drive(logged_in)
    assert (block["last_file"], block["error"], block["retry_at"]) == (NAME, "unreachable", None)
    assert block["error_during"] == "cleanup"
    assert datetime.fromisoformat(str(block["error_at"])) == await _newest_finished_at(app)


async def test_an_invalid_stored_drive_keep_is_listed(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await store_raw(app, "backup.drive_keep", 99)
    body = (await logged_in.get("/api/v1/backup/status")).json()
    assert body["drive"]["keep"] is None and "backup.drive_keep" in body["invalid_settings"]


async def test_a_reconnect_clears_what_the_old_connection_left(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    """Reports from before the current connection describe a grant or folder that's gone."""
    await _connected_days_ago(app, fake_drive)
    ok = {"status": "uploaded", "file": NAME, "count": 2, "deleted": [], "reason": None}
    bad = {"status": "failed", "file": NAME, "reason": "revoked"}
    day, hour = timedelta(days=1), timedelta(hours=1)
    await add_run(app, "success", created_ago=day, finished_ago=day, meta={"drive": ok})
    await add_run(app, "success", created_ago=hour, finished_ago=hour, meta={"drive": bad})
    before = await _drive(logged_in)
    assert (before["error"], before["error_during"]) == ("revoked", "upload")
    assert before["error_at"] is not None
    # Reconnect: a new grant and a new folder, as the device flow stores them.
    folder = fake_drive.add_folder()
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        await svc.set(gdrive_service.REFRESH_TOKEN, "invented-refresh-2", None)
        await svc.set(gdrive_service.FOLDER_ID, folder.id, None)
        await s.commit()
    block = await _drive(logged_in)
    assert (block["connected"], block["error"], block["retry_at"]) == (True, None, None)
    assert (block["error_at"], block["error_during"]) == (None, None)
    assert (block["last_file"], block["last_uploaded_at"], block["count"]) == (None, None, None)
    assert block["folder_url"] == f"https://drive.google.com/drive/folders/{folder.id}"


async def test_a_clean_upload_after_a_cleanup_failure_clears_the_problem(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await _connected_days_ago(app, fake_drive)
    later = "finpanel-auto-20261019-030000-000000.sql.enc"
    cleanup = {
        "status": "uploaded",
        "file": NAME,
        "count": None,
        "deleted": [],
        "reason": "error",
    }
    clean = {"status": "uploaded", "file": later, "count": 2, "deleted": [NAME], "reason": None}
    day, hour = timedelta(days=1), timedelta(hours=1)
    await add_run(app, "success", created_ago=day, finished_ago=day, meta={"drive": cleanup})
    await add_run(app, "success", created_ago=hour, finished_ago=hour, meta={"drive": clean})
    block = await _drive(logged_in)
    assert (block["error"], block["error_at"], block["error_during"]) == (None, None, None)
    assert (block["last_file"], block["count"]) == (later, 2)


async def test_a_retry_that_gave_up_is_dated_by_its_own_run(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    """`backup.drive_retry` reports too: its `gave_up` is the newest outcome, at its time."""
    await _connected_days_ago(app, fake_drive)
    failed = {"status": "failed", "file": NAME, "reason": "unreachable"}
    gave_up = {"status": "failed", "file": NAME, "reason": "gave_up"}
    two, one = timedelta(hours=2), timedelta(hours=1)
    await add_run(app, "success", created_ago=two, finished_ago=two, meta={"drive": failed})
    await add_run(
        app,
        "success",
        created_ago=one,
        finished_ago=one,
        meta={"drive": gave_up},
        job=offsite.RETRY_JOB,
    )
    block = await _drive(logged_in)
    assert (block["error"], block["error_during"]) == ("gave_up", "upload")
    assert datetime.fromisoformat(str(block["error_at"])) == await _newest_finished_at(app)


async def test_the_jobs_say_what_they_do_with_google_drive(logged_in: httpx.AsyncClient) -> None:
    jobs = {j["name"]: j["description"] for j in (await logged_in.get("/api/v1/jobs")).json()}
    assert jobs["backup.run"] == (
        "Back up the database to the backups folder, and to Google Drive when it's connected"
    )
    assert jobs["backup.drive_retry"] == "Try again to send a backup that didn't reach Google Drive"


async def test_a_turned_off_drive_api_is_the_status_error(
    app: FastAPI, logged_in: httpx.AsyncClient, fake_drive: FakeDriveProvider
) -> None:
    await _connected_days_ago(app, fake_drive)
    later = "finpanel-auto-20261019-030000-000000.sql.enc"
    off = {"status": "failed", "file": later, "reason": "api_disabled"}
    hour = timedelta(hours=1)
    await add_run(app, "success", created_ago=hour, finished_ago=hour, meta={"drive": off})
    block = await _drive(logged_in)
    assert (block["error"], block["error_during"], block["retry_at"]) == (
        "api_disabled",
        "upload",
        None,
    )
