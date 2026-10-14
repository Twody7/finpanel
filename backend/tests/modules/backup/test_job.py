from __future__ import annotations

import hashlib
import hmac
import logging
import os
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from pydantic import SecretStr

from finpanel.modules.backup import service, writer
from finpanel.modules.backup.fileformat import password_for
from finpanel.modules.household.models import Household
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings.models import Setting
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import poll_queued, run_job
from tests.conftest import MASTER_KEY
from tests.modules.backup.conftest import csrf, decrypt, fake_pg_dump, job_ctx

PASSWORD = password_for(MASTER_KEY)
DUMP = "printf 'SELECT %s;\\n' invented"


def _autos(folder: Path) -> list[str]:
    return sorted(n for n in os.listdir(folder) if n.startswith("finpanel-auto-"))


async def _store_raw(app: FastAPI, key: str, value: object) -> None:
    """Writes a setting as an older release or a hand edit might have, past its validator."""
    async with app.state.session_factory() as s:
        s.add(Setting(key=key, value_plain=value, is_secret=False))
        await s.commit()


async def test_a_run_writes_a_backup_the_restore_tools_can_read(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), service.JOB_NAME)
    assert run.status == "success", run.error
    name = run.metadata_["file"]
    assert _autos(folder) == [name, f"{name}.hmac"]
    blob = (folder / name).read_bytes()
    assert decrypt(PASSWORD, blob) == b"SELECT invented;\n"
    mac = hmac.new(PASSWORD, blob, hashlib.sha256).hexdigest()
    assert (folder / f"{name}.hmac").read_text() == f"{mac}\n"
    assert run.metadata_ == {"file": name, "size": len(blob), "keep": 14, "pruned": []}


async def test_old_automatic_backups_go_beyond_keep_and_manual_ones_stay(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    for name in (
        "finpanel-auto-20260101-030000.sql.enc",
        "finpanel-auto-20260102-030000.sql.enc",
        "finpanel-20260101-120000.sql.enc",
    ):
        (folder / name).write_bytes(b"older")
        (folder / f"{name}.hmac").write_bytes(b"mac\n")
    async with app.state.session_factory() as s:
        await SettingsService(s, app.state.data_keys).set(service.KEEP_KEY, 2, None)
        await s.commit()
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), service.JOB_NAME)
    assert run.status == "success", run.error
    assert run.metadata_["pruned"] == ["finpanel-auto-20260101-030000.sql.enc"]
    new = run.metadata_["file"]
    assert _autos(folder) == sorted(
        [
            "finpanel-auto-20260102-030000.sql.enc",
            "finpanel-auto-20260102-030000.sql.enc.hmac",
            new,
            f"{new}.hmac",
        ]
    )
    assert (folder / "finpanel-20260101-120000.sql.enc").read_bytes() == b"older"


async def test_a_failing_pg_dump_fails_the_run_and_prunes_nothing(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    (folder / "finpanel-auto-20260101-030000.sql.enc").write_bytes(b"older")
    (folder / "finpanel-auto-20260101-030000.sql.enc.hmac").write_bytes(b"mac\n")
    async with app.state.session_factory() as s:
        await SettingsService(s, app.state.data_keys).set(service.KEEP_KEY, 1, None)
        await s.commit()
    script = fake_pg_dump(tmp_path, "echo 'invented failure' >&2\nexit 2")
    run = await run_job(job_ctx(app, folder, script), service.JOB_NAME)
    assert run.status == "failed"
    assert run.error is not None and "exit code 2: invented failure" in run.error
    assert sorted(os.listdir(folder)) == [
        "finpanel-auto-20260101-030000.sql.enc",
        "finpanel-auto-20260101-030000.sql.enc.hmac",
    ]


async def test_a_key_restore_would_read_differently_is_refused(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    ctx = job_ctx(
        app, folder, fake_pg_dump(tmp_path, DUMP), master_key=SecretStr(f" {MASTER_KEY} ")
    )
    run = await run_job(ctx, service.JOB_NAME)
    assert run.status == "failed"
    assert run.error is not None and "FINPANEL_MASTER_KEY in .env" in run.error
    assert os.listdir(folder) == []


async def test_a_key_with_a_non_ascii_character_fails_without_naming_it(
    household: Household, app: FastAPI, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    key = "é" + MASTER_KEY[1:]
    ctx = job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP), master_key=SecretStr(key))
    caplog.set_level(logging.DEBUG)
    run = await run_job(ctx, service.JOB_NAME)
    assert run.status == "failed"
    assert run.error is not None and "FINPANEL_MASTER_KEY in .env" in run.error
    record = f"{run.error} {caplog.text}"
    for leak in ("é", "\\xe9", "position 0", MASTER_KEY[1:]):
        assert leak not in record
    assert os.listdir(folder) == []


async def test_a_key_only_in_a_file_is_refused_since_restore_never_reads_that_file(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    key_file = tmp_path / "invented.key"
    key_file.write_text(f"{MASTER_KEY}\n")
    ctx = job_ctx(
        app, folder, fake_pg_dump(tmp_path, DUMP), master_key=None, master_key_file=key_file
    )
    run = await run_job(ctx, service.JOB_NAME)
    assert run.status == "failed"
    assert run.error is not None
    assert "FINPANEL_MASTER_KEY_FILE" in run.error and "docker compose up -d" in run.error
    assert os.listdir(folder) == []


def test_the_generated_key_gives_the_password_restore_derives(tmp_path: Path) -> None:
    from finpanel.core.config import get_settings

    (tmp_path / "master.key").write_text(f"{MASTER_KEY}\n")
    settings = get_settings().model_copy(update={"master_key": None, "data_dir": tmp_path})
    assert service.backup_password(settings) == PASSWORD


async def test_a_missing_folder_fails_with_the_fix(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    ctx = job_ctx(app, tmp_path / "absent", fake_pg_dump(tmp_path, DUMP))
    run = await run_job(ctx, service.JOB_NAME)
    assert run.status == "failed"
    assert run.error is not None and "isn't mounted" in run.error


async def test_a_relative_pg_dump_path_is_refused(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    ctx = job_ctx(app, folder, Path("pg_dump"))
    run = await run_job(ctx, service.JOB_NAME)
    assert run.status == "failed"
    assert run.error is not None and "FINPANEL_PG_DUMP" in run.error
    assert os.listdir(folder) == []


async def test_a_prune_that_fails_after_a_good_backup_is_a_warning_not_a_failure(
    household: Household, app: FastAPI, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()

    def refuse(_folder: Path, _keep: int) -> list[str]:
        raise PermissionError(13, "Permission denied", str(folder / "invented"))

    monkeypatch.setattr(writer, "prune", refuse)
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), service.JOB_NAME)
    assert run.status == "success", run.error
    assert run.error is None
    name = run.metadata_["file"]
    assert _autos(folder) == [name, f"{name}.hmac"]
    assert run.metadata_["pruned"] == []
    assert "Permission denied" in run.metadata_["warning"]


async def test_a_stored_keep_out_of_range_prunes_nothing(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    (folder / "finpanel-auto-20260101-030000.sql.enc").write_bytes(b"older")
    (folder / "finpanel-auto-20260101-030000.sql.enc.hmac").write_bytes(b"mac\n")
    await _store_raw(app, service.KEEP_KEY, 0)
    run = await run_job(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP)), service.JOB_NAME)
    assert run.status == "success", run.error
    assert run.metadata_["pruned"] == []
    assert "Keep" in run.metadata_["warning"]
    assert len(_autos(folder)) == 4


async def test_run_now_writes_an_automatic_backup(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    async with app.state.session_factory() as s:
        await jobs_service.enqueue(s, service.JOB_NAME)
        await s.commit()
    assert await poll_queued(job_ctx(app, folder, fake_pg_dump(tmp_path, DUMP))) == 1
    backups = [n for n in os.listdir(folder) if not n.endswith(".hmac")]
    assert len(backups) == 1 and writer.AUTOMATIC.fullmatch(backups[0])


async def test_no_secret_reaches_pg_dump_the_run_record_or_the_log(
    household: Household,
    app: FastAPI,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    folder = tmp_path / "backups"
    folder.mkdir()
    script = fake_pg_dump(tmp_path, "printf '%s\\n' \"$@\"\nenv")
    caplog.set_level(logging.DEBUG)
    run = await run_job(job_ctx(app, folder, script), service.JOB_NAME)
    assert run.status == "success", run.error
    seen = decrypt(PASSWORD, (folder / run.metadata_["file"]).read_bytes()).decode()
    record = f"{run.metadata_} {run.error} {caplog.text}"
    for secret in (MASTER_KEY, PASSWORD.decode()):
        assert secret not in seen
        assert secret not in record
    assert "FINPANEL_" not in seen


def test_triggers_from_the_settings() -> None:
    assert service.trigger_for("off", "03:00") is None
    assert service.trigger_for("daily", "03:00") == {"trigger": "cron", "hour": 3, "minute": 0}
    assert service.trigger_for("weekly", "22:15") == {
        "trigger": "cron",
        "hour": 22,
        "minute": 15,
        "day_of_week": "sun",
    }


@pytest.mark.parametrize(
    ("validate", "value"),
    [
        (service.validate_schedule, "hourly"),
        (service.validate_schedule, ["daily"]),
        (service.validate_time, "3:00"),
        (service.validate_time, "24:00"),
        (service.validate_time, "03:00\n"),
        (service.validate_time, "٠٣:00"),
        (service.validate_time, None),
        (service.validate_keep, 0),
        (service.validate_keep, 366),
        (service.validate_keep, "14"),
        (service.validate_keep, True),
        (service.validate_keep, None),
    ],
)
def test_the_validators_raise_value_error_for_anything_else(
    validate: object, value: object
) -> None:
    with pytest.raises(ValueError):
        validate(value)  # type: ignore[operator]


async def test_the_settings_and_their_limits(logged_in: httpx.AsyncClient) -> None:
    schema = {s["key"]: s for s in (await logged_in.get("/api/v1/settings/schema")).json()}
    assert schema["backup.schedule"]["value"] == "daily"
    assert schema["backup.time"]["value"] == "03:00"
    assert schema["backup.keep"]["value"] == 14
    headers = await csrf(logged_in)
    for key, value in (
        ("backup.schedule", "hourly"),
        ("backup.time", "3:00"),
        ("backup.time", "24:00"),
        ("backup.time", "03:00:00"),
        ("backup.keep", 0),
        ("backup.keep", 366),
        ("backup.keep", "14"),
    ):
        r = await logged_in.put(f"/api/v1/settings/{key}", json={"value": value}, headers=headers)
        assert r.status_code == 400, (key, value)
    for key, value in (
        ("backup.schedule", "weekly"),
        ("backup.time", "23:59"),
        ("backup.keep", 365),
        ("backup.keep", 1),
    ):
        r = await logged_in.put(f"/api/v1/settings/{key}", json={"value": value}, headers=headers)
        assert r.status_code == 200, (key, value)


async def test_admin_jobs_lists_the_backup_with_its_live_schedule(
    logged_in: httpx.AsyncClient,
) -> None:
    async def trigger() -> object:
        jobs = (await logged_in.get("/api/v1/jobs")).json()
        return next(j["trigger"] for j in jobs if j["name"] == "backup.run")

    assert await trigger() == {"trigger": "cron", "hour": 3, "minute": 0}
    headers = await csrf(logged_in)
    await logged_in.put(
        "/api/v1/settings/backup.schedule", json={"value": "weekly"}, headers=headers
    )
    await logged_in.put("/api/v1/settings/backup.time", json={"value": "22:15"}, headers=headers)
    assert await trigger() == {"trigger": "cron", "hour": 22, "minute": 15, "day_of_week": "sun"}
    await logged_in.put("/api/v1/settings/backup.schedule", json={"value": "off"}, headers=headers)
    assert await trigger() == {"trigger": "off"}


async def test_stored_settings_out_of_range_never_break_the_jobs_list(
    app: FastAPI, logged_in: httpx.AsyncClient
) -> None:
    await _store_raw(app, service.SCHEDULE_KEY, "hourly")
    await _store_raw(app, service.TIME_KEY, "25:99")
    r = await logged_in.get("/api/v1/jobs")
    assert r.status_code == 200
    backup = next(j for j in r.json() if j["name"] == "backup.run")
    assert backup["trigger"] == {"trigger": "cron", "hour": 3, "minute": 0}
