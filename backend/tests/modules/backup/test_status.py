from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import update

from finpanel.core import restore_gate
from finpanel.core.schedule import next_slot
from finpanel.modules.backup import service
from finpanel.modules.backup.slot import SLOT
from finpanel.modules.gdrive import service as gdrive_service
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.models import Setting
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.__main__ import start
from finpanel.worker.runner import INTERRUPTED, JobContext
from tests.modules.backup.conftest import add_run, csrf, store_raw
from tests.modules.gdrive.conftest import FakeDriveProvider, configure

DAY = timedelta(days=1)
FILE = {"file": "finpanel-auto-20261012-030000.sql.enc", "size": 48213}


async def _status(client: httpx.AsyncClient) -> dict[str, object]:
    r = await client.get("/api/v1/backup/status")
    assert r.status_code == 200
    return dict(r.json())


async def test_needs_a_login(client: httpx.AsyncClient) -> None:
    assert (await client.get("/api/v1/backup/status")).status_code == 401


async def test_a_fresh_install(logged_in: httpx.AsyncClient) -> None:
    body = await _status(logged_in)
    expected_next = next_slot({"trigger": "cron", "hour": 3, "minute": 0}, datetime.now(UTC))
    assert body["schedule"] == "daily" and body["time"] == "03:00" and body["keep"] == 14
    assert datetime.fromisoformat(str(body["next_run_at"])) == expected_next
    assert body["running"] is False and body["alert"] is None
    assert body["last_run"] is None and body["last_success"] is None
    assert body["invalid_settings"] == []
    assert body["paused"] is False


async def test_a_recent_success(logged_in: httpx.AsyncClient, app: FastAPI) -> None:
    await add_run(app, "success", created_ago=DAY / 2, finished_ago=DAY / 2, meta=FILE)
    body = await _status(logged_in)
    assert body["alert"] is None
    success = body["last_success"]
    assert isinstance(success, dict)
    assert success["file"] == FILE["file"] and success["size"] == FILE["size"]
    assert success["warning"] is None
    assert body["last_run"] == success


async def test_the_latest_failure_is_an_alert_with_a_readable_reason(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await add_run(app, "success", created_ago=DAY, finished_ago=DAY, meta=FILE)
    await add_run(
        app,
        "failed",
        created_ago=DAY / 4,
        finished_ago=DAY / 4,
        error="finpanel.modules.backup.errors.BackupError: The worker can't write to the "
        "backups folder.",
    )
    body = await _status(logged_in)
    assert body["alert"] == "failed"
    last = body["last_run"]
    assert isinstance(last, dict)
    assert last["error"] == "The worker can't write to the backups folder."
    success = body["last_success"]
    assert isinstance(success, dict) and success["file"] == FILE["file"]


async def test_an_interrupted_run_keeps_its_whole_reason(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await add_run(app, "failed", created_ago=DAY / 4, finished_ago=DAY / 4, error=INTERRUPTED)
    last = (await _status(logged_in))["last_run"]
    assert isinstance(last, dict) and last["error"] == INTERRUPTED


async def test_stale_after_twice_the_interval(logged_in: httpx.AsyncClient, app: FastAPI) -> None:
    await add_run(app, "success", created_ago=3 * DAY, finished_ago=3 * DAY, meta=FILE)
    assert (await _status(logged_in))["alert"] == "stale"
    headers = await csrf(logged_in)
    await logged_in.put(
        "/api/v1/settings/backup.schedule", json={"value": "weekly"}, headers=headers
    )
    assert (await _status(logged_in))["alert"] is None
    await logged_in.put("/api/v1/settings/backup.schedule", json={"value": "off"}, headers=headers)
    body = await _status(logged_in)
    assert body["alert"] is None and body["next_run_at"] is None


async def test_no_alert_while_off_even_after_a_failure(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await add_run(app, "failed", created_ago=DAY, finished_ago=DAY, error="Interrupted")
    headers = await csrf(logged_in)
    await logged_in.put("/api/v1/settings/backup.schedule", json={"value": "off"}, headers=headers)
    assert (await _status(logged_in))["alert"] is None


async def test_a_worker_that_never_picks_the_run_up_goes_stale(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    # The worker started (and stored the default) 3 days ago, then a run was queued.
    await store_raw(app, service.SCHEDULE_KEY, "daily", ago=3 * DAY)
    await add_run(app, "queued", created_ago=3 * DAY)
    body = await _status(logged_in)
    assert body["running"] is True
    assert body["alert"] == "stale"
    assert body["last_run"] is None


async def _started_worker(app: FastAPI, ago: timedelta) -> None:
    """A worker that started `ago` before now: its start stored the default schedule."""
    await start(JobContext(app.state.session_factory, app.state.settings, app.state.data_keys))
    async with app.state.session_factory() as s:
        await s.execute(
            update(Setting)
            .where(Setting.key == service.SCHEDULE_KEY)
            .values(updated_at=datetime.now(UTC) - ago)
        )
        await s.commit()


async def test_a_worker_started_3_days_ago_that_never_backed_up_goes_stale(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await _started_worker(app, 3 * DAY)
    body = await _status(logged_in)
    assert body["alert"] == "stale" and body["last_run"] is None


async def test_a_worker_started_a_day_ago_is_not_stale_yet(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await _started_worker(app, DAY)
    assert (await _status(logged_in))["alert"] is None


async def test_nothing_stored_and_no_run_means_no_worker_ever_started_and_no_alert(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    # Even with runs of other jobs weeks old (an upgrade): the backup's clock hasn't started.
    async with app.state.session_factory() as s:
        s.add(
            JobRun(
                job_name="maintenance.prune_sessions",
                status="success",
                created_at=datetime.now(UTC) - 30 * DAY,
                finished_at=datetime.now(UTC) - 30 * DAY,
            )
        )
        await s.commit()
    assert (await _status(logged_in))["alert"] is None


async def test_a_schedule_turned_on_long_ago_that_never_ran_goes_stale(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    # No run at all - the worker never started - yet the schedule has been on for 3 days.
    await store_raw(app, service.SCHEDULE_KEY, "daily", ago=3 * DAY)
    assert (await _status(logged_in))["alert"] == "stale"


async def test_a_schedule_turned_on_recently_is_not_stale_yet(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await store_raw(app, service.SCHEDULE_KEY, "daily", ago=DAY)
    assert (await _status(logged_in))["alert"] is None


async def test_turning_the_schedule_back_on_restarts_the_stale_clock(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await add_run(app, "success", created_ago=10 * DAY, finished_ago=10 * DAY, meta=FILE)
    await store_raw(app, service.SCHEDULE_KEY, "off", ago=10 * DAY)
    assert (await _status(logged_in))["alert"] is None
    headers = await csrf(logged_in)
    r = await logged_in.put(
        "/api/v1/settings/backup.schedule", json={"value": "daily"}, headers=headers
    )
    assert r.status_code == 200
    assert (await _status(logged_in))["alert"] is None


async def test_stale_is_the_same_whatever_the_timezone_of_now(
    household: Household, app: FastAPI
) -> None:
    await add_run(app, "success", created_ago=3 * DAY, finished_ago=3 * DAY, meta=FILE)
    now = datetime.now(UTC)
    elsewhere = now.astimezone(timezone(timedelta(hours=-11)))
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        utc = await service.status(s, svc, now)
        local = await service.status(s, svc, elsewhere)
    assert utc.alert == local.alert == "stale"
    assert utc.next_run_at == local.next_run_at


async def test_a_warning_on_the_latest_run_is_shown(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    warning = "The backup was written, but removing old backups failed: Permission denied."
    await add_run(
        app,
        "success",
        created_ago=DAY / 2,
        finished_ago=DAY / 2,
        meta={**FILE, "keep": None, "pruned": [], "warning": warning},
    )
    body = await _status(logged_in)
    last = body["last_run"]
    assert isinstance(last, dict) and last["warning"] == warning
    assert body["alert"] is None


async def test_stored_settings_out_of_range_read_as_what_the_worker_does(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await store_raw(app, service.SCHEDULE_KEY, "hourly")
    await store_raw(app, service.TIME_KEY, "25:99")
    await store_raw(app, service.KEEP_KEY, 0)
    body = await _status(logged_in)
    # The worker runs daily at 03:00 and prunes nothing; the status says so, and why.
    assert body["schedule"] == "daily" and body["time"] == "03:00" and body["keep"] is None
    assert body["next_run_at"] is not None
    assert body["invalid_settings"] == ["backup.schedule", "backup.time", "backup.keep"]


async def test_an_invalid_stored_setting_is_logged_once_not_every_minute(
    household: Household, app: FastAPI, caplog: pytest.LogCaptureFixture
) -> None:
    async with app.state.session_factory() as s:
        # A valid read re-arms the warning, whatever an earlier test left behind.
        await service.current_trigger(SettingsService(s, app.state.data_keys))
    await store_raw(app, service.SCHEDULE_KEY, "hourly")
    caplog.set_level(logging.WARNING, logger="finpanel.backup")
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        for _ in range(3):
            assert await service.current_trigger(svc) == {
                "trigger": "cron",
                "hour": 3,
                "minute": 0,
            }
        await service.status(s, svc, datetime.now(UTC))
    warned = [r for r in caplog.records if getattr(r, "setting", None) == service.SCHEDULE_KEY]
    assert len(warned) == 1


async def test_paused_while_the_worker_waits_for_the_restored_key(
    logged_in: httpx.AsyncClient, app: FastAPI, tmp_path: Path
) -> None:
    """After a restart_required restore the flag stays up until a start with the right key:
    the worker runs nothing (backups, bank syncs) until then."""
    app.state.settings = app.state.settings.model_copy(update={"data_dir": tmp_path})
    assert (await _status(logged_in))["paused"] is False
    restore_gate.raise_flag(tmp_path)
    assert (await _status(logged_in))["paused"] is True
    # A restore under way raises it too, for its few minutes: not the pause to explain.
    ticket = SLOT.take()
    assert ticket is not None
    try:
        assert (await _status(logged_in))["paused"] is False
    finally:
        SLOT.release(ticket)
    restore_gate.lower_flag(tmp_path)
    assert (await _status(logged_in))["paused"] is False


async def test_an_unreadable_flag_reads_as_not_paused_and_is_logged(
    logged_in: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """The bell polls the status on every page: a data dir it can't stat must not 500 it."""

    def unreadable(_data_dir: Path) -> bool:
        raise PermissionError("invented: permission denied")

    monkeypatch.setattr(restore_gate, "is_raised", unreadable)
    caplog.set_level(logging.WARNING, logger="finpanel.backup")
    assert (await _status(logged_in))["paused"] is False
    assert any("restore-in-progress flag" in r.getMessage() for r in caplog.records)


async def test_a_restore_is_reported_until_someone_dismisses_it(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    assert (await _status(logged_in))["restored_at"] is None
    await store_raw(app, service.RESTORED_KEY, "2026-10-20T09:30:00+00:00")
    body = await _status(logged_in)
    assert datetime.fromisoformat(str(body["restored_at"])) == datetime(
        2026, 10, 20, 9, 30, tzinfo=UTC
    )
    r = await logged_in.delete("/api/v1/backup/restore-notice", headers=await csrf(logged_in))
    assert r.status_code == 204
    assert (await _status(logged_in))["restored_at"] is None
    # Twice is fine: the notice is simply gone.
    r = await logged_in.delete("/api/v1/backup/restore-notice", headers=await csrf(logged_in))
    assert r.status_code == 204


async def test_the_restore_notice_ends_with_a_new_connection(
    logged_in: httpx.AsyncClient, app: FastAPI, fake_drive: FakeDriveProvider
) -> None:
    """Restore, Disconnect, Connect again: the Drive then connected is the person's own, not
    the old machine's, so the notice about that machine's grant does not come back."""
    restored = datetime.now(UTC) - timedelta(hours=1)
    await configure(app, connected=True, fake=fake_drive)
    async with app.state.session_factory() as s:
        # The restored grant: written before the restore, on the old machine.
        await s.execute(
            update(Setting)
            .where(Setting.key.like("gdrive.%"))
            .values(updated_at=restored - timedelta(days=3))
        )
        await s.commit()
    await store_raw(app, service.RESTORED_KEY, restored.isoformat())
    assert (await _status(logged_in))["restored_at"] is not None
    # A new Connect writes the grant and the folder again, after the restore.
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        await svc.set(gdrive_service.REFRESH_TOKEN, "invented-new-refresh", None)
        await s.commit()
    assert (await _status(logged_in))["restored_at"] is None


async def test_an_unreadable_restore_time_reads_as_no_restore(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await store_raw(app, service.RESTORED_KEY, "not a time")
    assert (await _status(logged_in))["restored_at"] is None


async def test_dismissing_the_restore_notice_needs_csrf(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    await store_raw(app, service.RESTORED_KEY, "2026-10-20T09:30:00+00:00")
    assert (await logged_in.delete("/api/v1/backup/restore-notice")).status_code == 403
    assert (await _status(logged_in))["restored_at"] is not None


async def test_the_restore_notice_is_internal(logged_in: httpx.AsyncClient) -> None:
    """Never in the settings form, and never written through the generic settings route."""
    schema = (await logged_in.get("/api/v1/settings/schema")).json()
    assert service.RESTORED_KEY not in str(schema)
    r = await logged_in.put(
        f"/api/v1/settings/{service.RESTORED_KEY}",
        json={"value": "2026-10-20T09:30:00+00:00"},
        headers=await csrf(logged_in),
    )
    assert r.status_code == 404


async def test_dismissing_the_restore_notice_needs_a_login(client: httpx.AsyncClient) -> None:
    assert (await client.delete("/api/v1/backup/restore-notice")).status_code == 401
