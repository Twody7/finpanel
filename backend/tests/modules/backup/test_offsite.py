from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from finpanel.modules.backup import offsite, writer
from finpanel.modules.gdrive.provider import (
    DriveApiDisabled,
    DriveAuthRevoked,
    DriveFile,
    DriveQuotaFull,
    DriveRefused,
    DriveUnreachable,
)
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.service import enqueue
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import poll_queued, run_job
from tests.modules.backup.conftest import fake_pg_dump, job_ctx
from tests.modules.gdrive.conftest import FakeDriveProvider, configure

DUMP = "printf 'SELECT %s;\\n' invented"


def _name(day: int) -> str:
    return f"finpanel-auto-200101{day:02d}-030000-000000.sql.enc"


def _f(name: str, minute: int = 0, ident: str | None = None) -> DriveFile:
    created = datetime(2001, 1, 1, tzinfo=UTC) + timedelta(minutes=minute)
    return DriveFile(ident or name, name, 10, created)


def _pair(day: int) -> list[DriveFile]:
    return [_f(_name(day), day), _f(f"{_name(day)}.hmac", day)]


def test_retention_keeps_the_newest_complete_pairs() -> None:
    files = [*_pair(1), *_pair(2), *_pair(3)]
    doomed = offsite.plan_retention(files, 2)
    assert sorted(f.name for f in doomed) == [_name(1), f"{_name(1)}.hmac"]


def test_retention_never_touches_a_name_the_backup_job_doesnt_write() -> None:
    others = [
        _f("notes.txt"),
        _f("finpanel-20010101-120000.sql.enc"),
        _f("finpanel-20010101-120000.sql.enc.hmac"),
        _f(f"{_name(1)}.bak"),
        _f("Finpanel-auto-20010101-030000-000000.sql.enc"),
        _f(f".{_name(1)}.partial"),
    ]
    doomed = offsite.plan_retention([*others, *_pair(1), *_pair(2), *_pair(3)], 1)
    assert sorted(f.name for f in doomed) == sorted(
        [_name(1), f"{_name(1)}.hmac", _name(2), f"{_name(2)}.hmac"]
    )


def test_a_lone_sidecar_goes_an_old_lone_backup_goes_and_a_new_one_waits() -> None:
    files = [
        _f(_name(5)),  # older than every kept backup, its .hmac never came
        _f(f"{_name(6)}.hmac"),  # its backup is gone
        *_pair(7),
        *_pair(8),
        _f(_name(9), 9),  # newest, its .hmac may still be on its way
    ]
    doomed = offsite.plan_retention(files, 2)
    assert sorted(f.name for f in doomed) == sorted([_name(5), f"{_name(6)}.hmac"])


def test_a_name_sent_twice_keeps_its_newest_copy() -> None:
    files = [*_pair(1), _f(_name(1), 99, ident="dup")]
    doomed = offsite.plan_retention(files, 2)
    assert [(f.id, f.name) for f in doomed] == [(_name(1), _name(1))]


def test_keep_beyond_what_is_there_deletes_nothing() -> None:
    assert offsite.plan_retention([*_pair(1)], 30) == []


async def _connected(app: FastAPI, fake: FakeDriveProvider, days: tuple[int, ...]) -> str:
    await configure(app, connected=True, fake=fake)
    folder_id = next(iter(fake.folders))
    for day in days:
        fake.add_file(folder_id, _name(day))
        fake.add_file(folder_id, f"{_name(day)}.hmac")
    return folder_id


async def test_a_backup_reaches_drive_and_drive_keeps_the_newest_two(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    folder_id = await _connected(app, fake_drive, (1, 2))
    folder = tmp_path / "backups"
    folder.mkdir()
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    new = run.metadata_["file"]
    assert run.status == "success"
    assert run.metadata_["drive"] == {
        "status": "uploaded",
        "file": new,
        "count": 2,
        "deleted": [_name(1), f"{_name(1)}.hmac"],
        "reason": None,
    }
    assert fake_drive.uploaded == [new, f"{new}.hmac"]
    assert fake_drive.names(folder_id) == sorted([_name(2), f"{_name(2)}.hmac", new, f"{new}.hmac"])


async def test_a_failed_upload_deletes_nothing_and_the_retry_sends_only_what_is_missing(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    """Review Focus 4: the .hmac's upload drops; nothing old goes, and the retry finishes it."""
    folder_id = await _connected(app, fake_drive, (1, 2))
    folder = tmp_path / "backups"
    folder.mkdir()
    fake_drive.raise_on["upload"] = [None, DriveUnreachable("dropped")]
    ctx = job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP))
    run = await run_job(ctx, "backup.run")
    new = run.metadata_["file"]
    report = run.metadata_["drive"]
    assert run.status == "success"  # the local backup stands
    assert (report["status"], report["reason"]) == ("failed", "unreachable")
    retry_at = datetime.fromisoformat(report["retry_at"])
    assert timedelta(minutes=9) < retry_at - datetime.now(UTC) <= timedelta(minutes=10)
    assert "delete" not in fake_drive.calls
    assert new in fake_drive.names(folder_id) and f"{new}.hmac" not in fake_drive.names(folder_id)
    async with app.state.session_factory() as s:
        trigger = await offsite.retry_trigger(SettingsService(s, app.state.data_keys))
    assert trigger == {"trigger": "date", "run_date": report["retry_at"]}

    retry = await run_job(ctx, offsite.RETRY_JOB)
    assert retry.metadata_["drive"]["status"] == "uploaded"
    assert fake_drive.uploaded == [new, f"{new}.hmac"]  # the backup wasn't sent twice
    assert fake_drive.names(folder_id) == sorted([_name(2), f"{_name(2)}.hmac", new, f"{new}.hmac"])
    async with app.state.session_factory() as s:
        assert await offsite.retry_trigger(SettingsService(s, app.state.data_keys)) is None


async def test_three_failed_tries_give_up_and_say_so(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    ctx = job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP))
    fake_drive.raise_on["upload"] = [DriveUnreachable("x")] * 4
    first = await run_job(ctx, "backup.run")
    reasons = []
    for _ in range(3):
        reasons.append((await run_job(ctx, offsite.RETRY_JOB)).metadata_["drive"]["reason"])
    assert first.metadata_["drive"]["reason"] == "unreachable"
    assert reasons == ["unreachable", "unreachable", "gave_up"]
    async with app.state.session_factory() as s:
        assert await offsite.retry_trigger(SettingsService(s, app.state.data_keys)) is None


async def test_a_revoked_grant_mid_retention_keeps_the_new_backup_and_says_reconnect(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    """Review Focus 5: the grant dies between two deletes; the new backup stays, the rest waits."""
    folder_id = await _connected(app, fake_drive, (1, 2, 3))
    folder = tmp_path / "backups"
    folder.mkdir()
    fake_drive.raise_on["delete"] = [None, DriveAuthRevoked("gone")]
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    new = run.metadata_["file"]
    report = run.metadata_["drive"]
    assert (report["status"], report["reason"], report["count"]) == ("uploaded", "revoked", None)
    assert {new, f"{new}.hmac"} <= set(fake_drive.names(folder_id))
    assert len(fake_drive.deleted) == 1
    async with app.state.session_factory() as s:
        assert await offsite.retry_trigger(SettingsService(s, app.state.data_keys)) is None


async def test_a_full_drive_is_reported_and_not_retried(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    fake_drive.raise_on["upload"] = [DriveQuotaFull("full")]
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    assert (run.metadata_["drive"]["status"], run.metadata_["drive"]["reason"]) == (
        "failed",
        "quota_full",
    )
    assert "retry_at" not in run.metadata_["drive"]


@pytest.mark.parametrize(
    ("error", "reason"),
    [(DriveApiDisabled("off"), "api_disabled"), (DriveRefused("400"), "error")],
)
async def test_a_lasting_refusal_is_reported_and_not_retried(
    household: Household,
    app: FastAPI,
    tmp_path: Path,
    fake_drive: FakeDriveProvider,
    error: Exception,
    reason: str,
) -> None:
    """Only an upload that couldn't reach Google is tried again: a turned-off Drive API stays
    off until someone turns it on."""
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    fake_drive.raise_on["upload"] = [error]
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    assert (run.metadata_["drive"]["status"], run.metadata_["drive"]["reason"]) == (
        "failed",
        reason,
    )
    assert "retry_at" not in run.metadata_["drive"]
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        assert await offsite.pending(svc) is None
        assert await offsite.retry_trigger(svc) is None


async def test_the_safety_backup_before_a_restore_never_goes_to_drive(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    ctx = job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP))
    # Twelve automatic backups already, more than Keep (2 here): the safety copy is a manual
    # one, so it never counts towards Keep, and its run deletes nothing.
    autos = [f"finpanel-auto-202610{day:02d}-030000-000000.sql.enc" for day in range(1, 13)]
    for name in autos:
        (folder / name).write_bytes(b"backup")
        (folder / f"{name}.hmac").write_bytes(b"mac\n")
    async with app.state.session_factory() as s:
        await SettingsService(s, app.state.data_keys).set("backup.keep", 2, None)
        await enqueue(s, "backup.run", {"drive": False, "reason": "before_restore"})
        await s.commit()
    assert await poll_queued(ctx) == 1
    assert fake_drive.uploaded == []
    manual = sorted(n for n in os.listdir(folder) if n.startswith("finpanel-manual-"))
    assert len(manual) == 2 and manual[0].endswith(".sql.enc")
    assert manual[1] == f"{manual[0]}.hmac"
    assert all((folder / n).exists() for n in autos)
    # The next automatic backup prunes down to Keep, and the safety copy stays.
    async with app.state.session_factory() as s:
        await enqueue(s, "backup.run", {"drive": False})
        await s.commit()
    assert await poll_queued(ctx) == 1
    assert sorted(n for n in os.listdir(folder) if n.startswith("finpanel-manual-")) == manual
    assert len([n for n in os.listdir(folder) if writer.AUTOMATIC.fullmatch(n)]) == 2


async def test_a_safety_copy_never_goes_to_drive_even_without_the_drive_flag(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    ctx = job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP))
    async with app.state.session_factory() as s:
        await enqueue(s, "backup.run", {"reason": "before_restore"})
        await s.commit()
    assert await poll_queued(ctx) == 1
    assert fake_drive.uploaded == []


async def test_without_drive_a_backup_reads_as_before(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    assert "drive" not in run.metadata_ and fake_drive.calls == []


async def test_drive_keep_is_a_whole_number_from_1_to_30(logged_in: httpx.AsyncClient) -> None:
    from tests.modules.backup.conftest import csrf

    h = await csrf(logged_in)
    for value, status in ((0, 400), (31, 400), (True, 400), (3, 200)):
        r = await logged_in.put(
            "/api/v1/settings/backup.drive_keep", json={"value": value}, headers=h
        )
        assert r.status_code == status, value


@pytest.mark.parametrize("attempts", [0, 1, 2])
async def test_the_retry_schedule_follows_the_attempts(
    household: Household, app: FastAPI, attempts: int
) -> None:
    failed = datetime(2026, 10, 19, 3, 0, tzinfo=UTC)
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        await svc.set(
            offsite.PENDING_KEY,
            {"file": _name(1), "failed_at": failed.isoformat(), "attempts": attempts},
            None,
        )
        trigger = await offsite.retry_trigger(svc)
    expected = failed + offsite.RETRY_AFTER[attempts]
    assert trigger == {"trigger": "date", "run_date": expected.isoformat()}


async def test_a_newer_upload_clears_an_older_waiting_retry(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        failed = datetime.now(UTC) - timedelta(minutes=5)
        await svc.set(
            offsite.PENDING_KEY,
            {"file": _name(1), "failed_at": failed.isoformat(), "attempts": 0},
            None,
        )
        await s.commit()
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    assert run.metadata_["drive"]["status"] == "uploaded"
    async with app.state.session_factory() as s:
        assert await offsite.retry_trigger(SettingsService(s, app.state.data_keys)) is None


async def test_a_retry_that_meets_another_problem_reports_it_and_stops(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    ctx = job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP))
    fake_drive.raise_on["upload"] = [DriveUnreachable("x")]
    first = await run_job(ctx, "backup.run")
    assert first.metadata_["drive"]["reason"] == "unreachable"
    fake_drive.raise_on["upload"] = [DriveQuotaFull("full")]
    retry = (await run_job(ctx, offsite.RETRY_JOB)).metadata_["drive"]
    assert (retry["status"], retry["reason"]) == ("failed", "quota_full")
    assert "retry_at" not in retry
    async with app.state.session_factory() as s:
        assert await offsite.retry_trigger(SettingsService(s, app.state.data_keys)) is None


async def test_a_retry_whose_backup_was_pruned_locally_gives_up(
    household: Household, app: FastAPI, tmp_path: Path, fake_drive: FakeDriveProvider
) -> None:
    """Nothing is left to send: the run says it gave up, so the earlier `unreachable` clears."""
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()
    async with app.state.session_factory() as s:
        svc = SettingsService(s, app.state.data_keys)
        failed = datetime.now(UTC) - timedelta(minutes=15)
        await svc.set(
            offsite.PENDING_KEY,
            {"file": _name(1), "failed_at": failed.isoformat(), "attempts": 0},
            None,
        )
        await s.commit()
    retry = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), offsite.RETRY_JOB)
    assert retry.metadata_["drive"] == {"status": "failed", "file": _name(1), "reason": "gave_up"}
    assert fake_drive.uploaded == []
    async with app.state.session_factory() as s:
        assert await offsite.retry_trigger(SettingsService(s, app.state.data_keys)) is None


async def test_nothing_on_the_drive_side_fails_a_written_backup(
    household: Household,
    app: FastAPI,
    tmp_path: Path,
    fake_drive: FakeDriveProvider,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Even a database error while recording the Drive outcome leaves the run a success."""
    await _connected(app, fake_drive, ())
    folder = tmp_path / "backups"
    folder.mkdir()

    async def broken(_svc: SettingsService) -> int | None:
        raise RuntimeError("the database went away")

    monkeypatch.setattr(offsite, "drive_keep", broken)
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), "backup.run")
    new = run.metadata_["file"]
    assert run.status == "success"
    assert run.metadata_["drive"] == {"status": "failed", "file": new, "reason": "error"}
    assert (folder / new).is_file() and (folder / f"{new}.hmac").is_file()
