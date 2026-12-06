from __future__ import annotations

import asyncio
import base64
import contextlib
import errno
import json
import logging
import os
import tempfile
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, UploadFile
from sqlalchemy import select

from finpanel.core import master_key, restore_gate
from finpanel.core.audit import AuditLog
from finpanel.core.config import reset_settings_cache
from finpanel.main import create_app
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import create_user
from finpanel.modules.backup import restore_router, scratch, slot, uploads
from finpanel.modules.backup.deps import restarter, safety, setup_safety, worker_gate
from finpanel.modules.backup.restore import RestoreFiles
from finpanel.modules.household.models import Household
from finpanel.worker.runner import poll_queued
from tests.conftest import BOOTSTRAP_TOKEN, MASTER_KEY, PASSWORD, enable_totp, login
from tests.modules.backup.conftest import (
    PgTools,
    fake_pg_dump,
    household_name,
    instant_gate,
    job_ctx,
    seed,
    take_backup,
)

MakeDb = Callable[[], Awaitable[str]]
OTHER_KEY = base64.b64encode(b"\x02" * 32).decode()
TOKEN_HEADER = "X-Setup-Token"


@dataclass
class Rt:
    url: str
    app: FastAPI
    client: httpx.AsyncClient
    data: Path
    restarts: list[int] = field(default_factory=list)
    safety_runs: list[int] = field(default_factory=list)
    dirs: list[Path] = field(default_factory=list)


@pytest.fixture
async def backup_files(restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path) -> RestoreFiles:
    src = await restore_db()
    await seed(src, MASTER_KEY)
    return await take_backup(src, tmp_path / "backups", MASTER_KEY, pg_tools.pg_dump)


@pytest.fixture
async def rt(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[Rt]:
    """An app whose database is a throwaway one a restore may replace. The worker parks at
    once, the restart and the safety backup are recorded, not run, and every temp dir a
    restore makes is recorded. Afterwards no restore is left running, and the slot is held
    exactly when a restart was scheduled: the process that restarts keeps it until it goes."""
    url = await restore_db()
    data = tmp_path / "data"
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(data))
    monkeypatch.setenv("FINPANEL_PSQL", str(pg_tools.psql))
    monkeypatch.setattr(restore_router, "RESTART_DELAY_S", 0.0)
    reset_settings_cache()
    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            box = Rt(url, app, c, data)
            real = tempfile.mkdtemp

            def recording(**kw: Any) -> str:
                path = real(**kw)
                box.dirs.append(Path(path))
                return path

            monkeypatch.setattr(uploads.tempfile, "mkdtemp", recording)

            async def recorded_safety(seconds: float) -> None:
                box.safety_runs.append(1)

            app.dependency_overrides[worker_gate] = lambda: instant_gate
            app.dependency_overrides[restarter] = lambda: lambda: box.restarts.append(1)
            app.dependency_overrides[safety] = lambda: recorded_safety
            app.dependency_overrides[setup_safety] = lambda: recorded_safety
            yield box
            await asyncio.wait_for(
                asyncio.gather(*restore_router.running(), return_exceptions=True), 60
            )
            await asyncio.sleep(0.05)  # a restart scheduled at the very end has fired
            assert slot.SLOT.busy() == bool(box.restarts)


def _multipart(files: RestoreFiles, **fields: str) -> dict[str, Any]:
    return {
        "files": {
            "backup": (files.name, files.backup.read_bytes(), "application/octet-stream"),
            "sidecar": (f"{files.name}.hmac", files.sidecar.read_bytes(), "text/plain"),
        },
        "data": fields,
    }


async def _setup_restore(
    rt: Rt, files: RestoreFiles, *, token: str | bytes = BOOTSTRAP_TOKEN, **over: str
) -> httpx.Response:
    fields = {"key": MASTER_KEY, **over}
    return await rt.client.post(
        "/api/v1/setup/restore", headers={TOKEN_HEADER: token}, **_multipart(files, **fields)
    )


async def _restarted(rt: Rt, times: int = 1) -> None:
    """The restart is scheduled once the restore's outcome is final, just after the response."""
    for _ in range(200):
        if len(rt.restarts) >= times:
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"no restart: {rt.restarts}")


def _no_dir_left(rt: Rt) -> None:
    assert rt.dirs, "no restore received its files"
    assert [d for d in rt.dirs if d.exists()] == []


async def _audited(rt: Rt, action: str) -> list[dict[str, Any]]:
    async with rt.app.state.session_factory() as s:
        rows = (await s.execute(select(AuditLog).where(AuditLog.action == action))).scalars()
        return [r.metadata_ for r in rows]


async def test_a_fresh_install_restores_with_its_setup_token(
    rt: Rt, backup_files: RestoreFiles, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    r = await _setup_restore(rt, backup_files)
    assert r.status_code == 202, r.text
    assert r.json() == {
        "state": "restarting",
        "key_source": "env",
        "boot_id": rt.app.state.boot_id,
    }
    await _restarted(rt)
    assert rt.safety_runs == []  # nothing here to keep
    assert await household_name(rt.url) == "Before"
    assert MASTER_KEY not in caplog.text and MASTER_KEY[:20] not in caplog.text
    assert BOOTSTRAP_TOKEN not in caplog.text
    _no_dir_left(rt)


@pytest.mark.parametrize("token", ["", "wrong-token", "é-not-ascii".encode()])
async def test_without_the_setup_token_nothing_happens(
    rt: Rt, backup_files: RestoreFiles, token: str | bytes
) -> None:
    r = await _setup_restore(rt, backup_files, token=token)
    assert r.status_code == 403
    assert await household_name(rt.url) is None and rt.restarts == []


async def test_the_token_in_the_form_counts_for_nothing(rt: Rt, backup_files: RestoreFiles) -> None:
    r = await rt.client.post(
        "/api/v1/setup/restore",
        **_multipart(backup_files, key=MASTER_KEY, setup_token=BOOTSTRAP_TOKEN),
    )
    assert r.status_code == 403


async def test_a_set_up_finpanel_points_to_admin(rt: Rt, backup_files: RestoreFiles) -> None:
    async with rt.app.state.session_factory() as s:
        h = Household(name="Here")
        s.add(h)
        await s.flush()
        await create_user(s, h.id, "dave", PASSWORD)
        await s.commit()
    r = await _setup_restore(rt, backup_files)
    assert (r.status_code, r.json()["reason"]) == (409, "setup_done")
    assert await household_name(rt.url) == "Here"


async def test_data_kept_by_reset_account_gets_a_safety_backup_first(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    async with rt.app.state.session_factory() as s:
        s.add(Household(name="Kept"))
        await s.commit()
    r = await _setup_restore(rt, backup_files)
    assert r.status_code == 202 and rt.safety_runs == [1]


async def test_a_setup_restores_failed_safety_backup_never_points_to_admin(
    rt: Rt, backup_files: RestoreFiles, tmp_path: Path
) -> None:
    """Data kept by reset-account gets a safety backup first. If it fails, the person has no
    login yet, so the refusal can't send them to Admin → Backups."""
    async with rt.app.state.session_factory() as s:
        s.add(Household(name="Kept"))
        await s.commit()
    del rt.app.dependency_overrides[setup_safety]
    folder = tmp_path / "safety-backups"
    folder.mkdir()
    bad = job_ctx(rt.app, folder, fake_pg_dump(tmp_path / "bad", "echo 'disk full' >&2\nexit 2"))
    request = asyncio.create_task(_setup_restore(rt, backup_files))
    for _ in range(200):
        if await poll_queued(bad):
            break
        await asyncio.sleep(0.05)
    r = await asyncio.wait_for(request, 30)
    assert (r.status_code, r.json()["reason"]) == (409, "safety_failed")
    detail = r.json()["detail"]
    assert "disk full" in detail and "Admin" not in detail
    assert "backups folder" in detail
    assert await household_name(rt.url) == "Kept" and rt.restarts == []


@pytest.mark.skipif(os.geteuid() == 0, reason="root reads anywhere")
@pytest.mark.parametrize("via", ["setup", "admin"])
async def test_a_backups_folder_the_worker_cannot_use_refuses_at_once_and_says_so(
    rt: Rt, backup_files: RestoreFiles, tmp_path: Path, via: str
) -> None:
    """CI's e2e: the host's folder was mode 0700 and another uid's, so the worker's safety
    backup failed on its first look into it. The real job runs: the restore is refused within a
    poll of the run failing, in words that name the backups folder, never "[Errno 13]" and the
    worker's path."""
    if via == "setup":
        async with rt.app.state.session_factory() as s:
            s.add(Household(name="Kept"))
            await s.commit()
        del rt.app.dependency_overrides[setup_safety]
        request = asyncio.create_task(_setup_restore(rt, backup_files))
    else:
        h = await _admin(rt)
        del rt.app.dependency_overrides[safety]
        form = _multipart(backup_files, **ADMIN_FORM)
        request = asyncio.create_task(rt.client.post("/api/v1/backup/restore", headers=h, **form))
    folder = tmp_path / "unusable-backups"
    folder.mkdir(mode=0o000)
    try:
        worker = job_ctx(rt.app, folder, fake_pg_dump(tmp_path / "ok", "printf 'SELECT 1;\\n'"))
        for _ in range(200):
            if await poll_queued(worker):
                break
            await asyncio.sleep(0.05)
        else:
            raise AssertionError("the restore queued no safety backup")
        failed_at = time.monotonic()
        r = await asyncio.wait_for(request, 30)
        answered_in = time.monotonic() - failed_at
    finally:
        folder.chmod(0o700)
    assert (r.status_code, r.json()["reason"]) == (409, "safety_failed")
    detail = r.json()["detail"]
    assert "The worker can't write to the backups folder." in detail
    assert "Errno" not in detail and "unusable-backups" not in detail
    # The safety step polls the run every 2 s: a few polls at most on a slow runner, never the
    # 4-minute budget.
    assert answered_in < 20, answered_in
    assert rt.restarts == []


async def test_the_setup_route_takes_five_tries_an_hour(rt: Rt, backup_files: RestoreFiles) -> None:
    codes = [(await _setup_restore(rt, backup_files, token="wrong")).status_code for _ in range(6)]
    assert codes == [403] * 5 + [429]


async def test_an_oversized_backup_is_refused_and_its_temp_dir_goes(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(uploads, "MAX_BACKUP_BYTES", 100)
    r = await _setup_restore(rt, backup_files)
    assert (r.status_code, r.json()["reason"]) == (400, "too_large")
    _no_dir_left(rt)


async def _admin(rt: Rt) -> dict[str, str]:
    async with rt.app.state.session_factory() as s:
        h = Household(name="After")
        s.add(h)
        await s.flush()
        u = await create_user(s, h.id, "dave", PASSWORD)
        await s.commit()
    await enable_totp(rt.app, u.id)
    assert (await login(rt.app, rt.client, u.id)).status_code == 200
    token = (await rt.client.get("/api/v1/auth/session")).json()["csrf_token"]
    return {"X-CSRF-Token": token}


ADMIN_FORM = {"key": MASTER_KEY, "password": PASSWORD, "confirm": "replace everything"}


async def test_admin_restore_needs_the_password_and_the_typed_confirmation(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    h = await _admin(rt)

    async def post(**over: str) -> httpx.Response:
        form = _multipart(backup_files, **{**ADMIN_FORM, **over})
        return await rt.client.post("/api/v1/backup/restore", headers=h, **form)

    r = await post(confirm="replace")
    assert (r.status_code, r.json()["reason"]) == (400, "confirm")
    r = await post(password="not-it")
    assert (r.status_code, r.json()["reason"]) == (400, "password")
    assert await _audited(rt, "backup.restore_refused") == [{"reason": "password"}]
    assert await household_name(rt.url) == "After" and rt.safety_runs == []
    r = await post(confirm="  Replace Everything ")
    assert r.status_code == 202, r.text
    await _restarted(rt)
    assert rt.safety_runs == [1]
    assert await household_name(rt.url) == "Before"
    # S3-9: the restored database's own audit line names who restored it.
    (restored,) = await _audited(rt, "backup.restored")
    assert restored["by"] == "dave" and restored["via"] == "admin"


async def test_admin_restore_needs_a_session_and_csrf(rt: Rt, backup_files: RestoreFiles) -> None:
    form = _multipart(backup_files, **ADMIN_FORM)
    assert (await rt.client.post("/api/v1/backup/restore", **form)).status_code == 401
    await _admin(rt)
    assert (await rt.client.post("/api/v1/backup/restore", **form)).status_code == 403


async def test_a_refusal_is_a_problem_with_its_reason_and_is_audited(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    other = "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI="
    r = await _setup_restore(rt, backup_files, key=other)
    assert (r.status_code, r.json()["reason"]) == (400, "wrong_key")
    assert r.json()["detail"].startswith("This key doesn't open this backup")
    assert not restore_gate.is_raised(rt.data)
    assert await _audited(rt, "backup.restore_refused") == [{"reason": "wrong_key"}]
    _no_dir_left(rt)


async def test_a_start_clears_what_an_interrupted_restore_left(
    restore_db: MakeDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = await restore_db()
    data = tmp_path / "data"
    restore_gate.raise_flag(data)
    (data / "master.key.new").write_text("stale\n")
    admin = scratch.admin_engine(url)
    live = scratch.live_name(url)
    await scratch.create(admin, f"{live}_old_20260101000000")
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(data))
    reset_settings_cache()
    app = create_app()
    async with app.router.lifespan_context(app):
        assert not restore_gate.is_raised(data)
        assert not (data / "master.key.new").exists()
        assert await scratch.leftovers(admin, live) == []
    await admin.dispose()


async def test_a_key_from_the_environment_that_differs_answers_restart_required(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, rt: Rt
) -> None:
    src = await restore_db()
    await seed(src, OTHER_KEY)
    files = await take_backup(src, tmp_path / "other", OTHER_KEY, pg_tools.pg_dump)
    r = await _setup_restore(rt, files, key=OTHER_KEY)
    assert r.status_code == 202, r.text
    assert r.json() == {
        "state": "restart_required",
        "key_source": "env",
        "boot_id": rt.app.state.boot_id,
    }
    # finpanel can't change FINPANEL_MASTER_KEY: no restart, and the worker stays parked
    # until the person sets it and restarts.
    await asyncio.sleep(0.05)
    assert rt.restarts == []
    assert restore_gate.is_raised(rt.data)
    assert await household_name(rt.url) == "Before"


async def test_a_request_that_goes_away_mid_restore_still_finishes_it_and_restarts(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    """A browser closed, or the proxy cut the request: the restore it started runs on, and the
    api still restarts on the restored data."""
    parked, release = asyncio.Event(), asyncio.Event()

    async def slow_gate(seconds: float) -> bool:
        parked.set()
        await release.wait()
        return True

    rt.app.dependency_overrides[worker_gate] = lambda: slow_gate
    request = asyncio.ensure_future(_setup_restore(rt, backup_files))
    await asyncio.wait_for(parked.wait(), 60)
    request.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await request
    assert slot.SLOT.busy()  # the restore holds it, not the request
    release.set()
    await asyncio.wait_for(asyncio.gather(*restore_router.running()), 60)
    assert await household_name(rt.url) == "Before"
    await _restarted(rt)
    _no_dir_left(rt)


async def test_an_unexpected_error_is_a_fixed_message_never_the_exception(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(settings: object, key: bytes) -> None:
        raise OSError("invented: /data/master.key.new is read-only")

    monkeypatch.setattr(master_key, "stage", broken)
    # Only a generated key is staged: the api's key source decides it, so act as one.
    rt.app.state.master_key = master_key.MasterKey(base64.b64decode(MASTER_KEY), "generated")
    r = await _setup_restore(rt, backup_files)
    assert r.status_code == 500
    body = r.json()
    assert (body["reason"], body["detail"]) == ("failed", restore_router.FAILED)
    assert "invented" not in r.text and "read-only" not in r.text
    assert await household_name(rt.url) is None and rt.restarts == []
    assert not restore_gate.is_raised(rt.data)
    assert await _audited(rt, "backup.restore_failed") == [{"reason": "failed"}]
    _no_dir_left(rt)


async def test_a_full_temp_space_is_a_fixed_message_and_is_audited(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def full(*args: object) -> None:
        raise OSError(errno.ENOSPC, "invented: No space left on device")

    monkeypatch.setattr(uploads, "_copy", full)
    r = await _setup_restore(rt, backup_files)
    assert r.status_code == 500
    assert (r.json()["reason"], r.json()["detail"]) == ("upload_failed", restore_router.NO_ROOM)
    assert "invented" not in r.text
    assert await _audited(rt, "backup.restore_failed") == [{"reason": "upload_failed"}]
    _no_dir_left(rt)


async def test_the_uploads_are_closed_once_copied(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Starlette's spooled copies are freed for the minutes the restore runs."""
    seen: list[UploadFile] = []
    real = uploads.receive

    async def receive(backup: UploadFile, sidecar: UploadFile) -> RestoreFiles:
        seen.extend([backup, sidecar])
        return await real(backup, sidecar)

    closed: list[bool] = []

    async def gate(seconds: float) -> bool:
        closed.extend(u.file.closed for u in seen)
        return True

    monkeypatch.setattr(uploads, "receive", receive)
    rt.app.dependency_overrides[worker_gate] = lambda: gate
    assert (await _setup_restore(rt, backup_files)).status_code == 202
    assert closed == [True, True]


# Before the body: nothing of a restore request is read until its sender has shown it may send
# one, and no second one is read while a restore runs.


async def _raw(app: FastAPI, path: str, headers: dict[str, str]) -> tuple[int, dict[str, Any], int]:
    """POSTs to `path` straight through ASGI with a body that would take 200 MB: the status,
    the problem and how many body messages the app asked for."""
    asked = 0
    sent: list[dict[str, Any]] = []

    async def receive() -> dict[str, Any]:
        nonlocal asked
        asked += 1
        if asked > 1:
            return {"type": "http.disconnect"}
        return {"type": "http.request", "body": b"--x--\r\n", "more_body": False}

    async def send(message: dict[str, Any]) -> None:
        sent.append(message)

    raw = {
        "host": "testserver",
        "content-type": "multipart/form-data; boundary=x",
        "content-length": str(200 * 1024 * 1024),
        **headers,
    }
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "root_path": "",
        "headers": [(k.lower().encode(), v.encode()) for k, v in raw.items()],
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 443),
        "state": {},
    }
    await app(scope, receive, send)
    start = next(m for m in sent if m["type"] == "http.response.start")
    body = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    return start["status"], json.loads(body), asked


@pytest.fixture
def no_receive(monkeypatch: pytest.MonkeyPatch) -> None:
    async def never(*args: object) -> None:
        raise AssertionError("the body was copied")

    monkeypatch.setattr(uploads, "receive", never)


@pytest.mark.usefixtures("no_receive")
async def test_admin_restore_refuses_a_stranger_before_reading_the_body(rt: Rt) -> None:
    status, problem, asked = await _raw(rt.app, "/api/v1/backup/restore", {})
    assert (status, asked) == (401, 0)
    cookie = "finpanel_session=not-a-session"
    status, problem, asked = await _raw(rt.app, "/api/v1/backup/restore", {"cookie": cookie})
    assert (status, asked) == (401, 0)


@pytest.mark.usefixtures("no_receive")
async def test_admin_restore_refuses_a_missing_csrf_token_before_reading_the_body(
    rt: Rt,
) -> None:
    await _admin(rt)
    cookie = "; ".join(f"{k}={v}" for k, v in rt.client.cookies.items())
    status, _, asked = await _raw(rt.app, "/api/v1/backup/restore", {"cookie": cookie})
    assert (status, asked) == (403, 0)


@pytest.mark.usefixtures("no_receive")
@pytest.mark.parametrize("token", ["", "wrong"])
async def test_setup_restore_refuses_a_bad_token_before_reading_the_body(
    rt: Rt, token: str
) -> None:
    status, _, asked = await _raw(rt.app, "/api/v1/setup/restore", {TOKEN_HEADER: token})
    assert (status, asked) == (403, 0)


@pytest.mark.usefixtures("no_receive")
async def test_setup_restore_refuses_a_set_up_finpanel_before_reading_the_body(rt: Rt) -> None:
    await _admin(rt)
    headers = {TOKEN_HEADER: BOOTSTRAP_TOKEN}
    status, problem, asked = await _raw(rt.app, "/api/v1/setup/restore", headers)
    assert (status, problem["reason"], asked) == (409, "setup_done", 0)


@pytest.mark.usefixtures("no_receive")
async def test_a_second_restore_is_refused_before_its_body_is_read(rt: Rt) -> None:
    ticket = slot.SLOT.take()
    assert ticket is not None
    try:
        headers = {TOKEN_HEADER: BOOTSTRAP_TOKEN}
        status, problem, asked = await _raw(rt.app, "/api/v1/setup/restore", headers)
        assert (status, problem["reason"], asked) == (409, "running", 0)
    finally:
        slot.SLOT.release(ticket)


async def test_the_slot_comes_back_after_a_refused_copy(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    with monkeypatch.context() as m:
        m.setattr(uploads, "MAX_BACKUP_BYTES", 100)
        assert (await _setup_restore(rt, backup_files)).status_code == 400
    assert not slot.SLOT.busy()
    assert (await _setup_restore(rt, backup_files)).status_code == 202


async def test_a_restore_that_restarts_the_api_keeps_the_slot_until_it_goes(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    """The api is about to exit on the restored data, its key in memory the old one: no other
    restore, nor a bootstrap, starts in it."""
    assert (await _setup_restore(rt, backup_files)).status_code == 202
    await _restarted(rt)
    assert slot.SLOT.busy()
    h = await _admin_again(rt)
    form = _multipart(backup_files, **ADMIN_FORM)
    r = await rt.client.post("/api/v1/backup/restore", headers=h, **form)
    assert (r.status_code, r.json()["reason"]) == (409, "running")
    r = await rt.client.post(
        "/api/v1/setup/bootstrap",
        json={"username": "eve", "password": "Pa55word!x-long", "bootstrap_token": BOOTSTRAP_TOKEN},
    )
    assert (r.status_code, r.json()["reason"]) == (409, "running")


async def test_a_restore_that_restarts_nothing_gives_the_slot_back(
    restore_db: MakeDb, pg_tools: PgTools, tmp_path: Path, rt: Rt
) -> None:
    src = await restore_db()
    await seed(src, OTHER_KEY)
    files = await take_backup(src, tmp_path / "other", OTHER_KEY, pg_tools.pg_dump)
    r = await _setup_restore(rt, files, key=OTHER_KEY)
    assert r.json()["state"] == "restart_required"
    assert not slot.SLOT.busy()


async def _admin_again(rt: Rt) -> dict[str, str]:
    """Signs in as the restored data's own login (tests.modules.backup.conftest.seed)."""
    async with rt.app.state.session_factory() as s:
        dave = (await s.execute(select(User.id).where(User.username == "dave"))).scalar_one()
    await enable_totp(rt.app, dave)
    assert (await login(rt.app, rt.client, dave)).status_code == 200
    return {"X-CSRF-Token": (await rt.client.get("/api/v1/auth/session")).json()["csrf_token"]}


async def test_a_strangers_junk_never_spends_the_admins_tries(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    form = _multipart(backup_files, **ADMIN_FORM)
    codes = [(await rt.client.post("/api/v1/backup/restore", **form)).status_code for _ in range(6)]
    assert codes == [401] * 6
    h = await _admin(rt)
    r = await rt.client.post("/api/v1/backup/restore", headers=h, **form)
    assert r.status_code == 202, r.text


async def test_the_admin_route_takes_five_tries_an_hour_per_person(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    h = await _admin(rt)
    form = _multipart(backup_files, **{**ADMIN_FORM, "confirm": "no"})
    codes = [
        (await rt.client.post("/api/v1/backup/restore", headers=h, **form)).status_code
        for _ in range(6)
    ]
    assert codes == [400] * 5 + [429]


async def test_bootstrap_waits_while_a_restore_runs(rt: Rt) -> None:
    ticket = slot.SLOT.take()
    assert ticket is not None
    try:
        r = await rt.client.post(
            "/api/v1/setup/bootstrap",
            json={
                "username": "eve",
                "password": "Pa55word!x-long",
                "bootstrap_token": BOOTSTRAP_TOKEN,
            },
        )
        assert (r.status_code, r.json()["reason"]) == (409, "running")
    finally:
        slot.SLOT.release(ticket)


async def test_a_login_made_during_a_setup_restore_stops_it_before_the_swap(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    async def gate(seconds: float) -> bool:
        async with rt.app.state.session_factory() as s:
            h = Household(name="Here")
            s.add(h)
            await s.flush()
            await create_user(s, h.id, "eve", PASSWORD)
            await s.commit()
        return True

    rt.app.dependency_overrides[worker_gate] = lambda: gate
    r = await _setup_restore(rt, backup_files)
    assert (r.status_code, r.json()["reason"]) == (409, "setup_done")
    assert await household_name(rt.url) == "Here"
    assert not restore_gate.is_raised(rt.data)


async def test_a_restore_that_can_neither_finish_nor_undo_restarts_to_finish(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The double failure: the key can't be put in place, and the swap can't be undone. The
    api restarts, and its start puts master.key.new in place. Until then, no other restore may
    run, nor take that file away."""
    other = base64.b64decode(OTHER_KEY)
    rt.data.mkdir(parents=True, exist_ok=True)
    (rt.data / master_key.GENERATED_FILENAME).write_text(OTHER_KEY + "\n")
    rt.app.state.master_key = master_key.MasterKey(other, "generated")
    broken = [True]
    real_commit, real_undo = master_key.commit_staged, scratch.swap_back

    def commit(settings: Any) -> None:
        if broken[0]:
            raise OSError(30, "invented: Read-only file system")
        real_commit(settings)

    async def undo(*args: Any) -> None:
        if broken[0]:
            raise RuntimeError("invented undo failure")
        await real_undo(*args)

    monkeypatch.setattr(master_key, "commit_staged", commit)
    monkeypatch.setattr(scratch, "swap_back", undo)
    r = await _setup_restore(rt, backup_files)
    assert r.status_code == 500
    assert (r.json()["reason"], r.json()["detail"]) == ("restart_needed", restore_router.FINISHING)
    await _restarted(rt)
    staged = rt.data / master_key.STAGED_FILENAME
    assert staged.read_text().strip() == MASTER_KEY

    # The restored data is live, with its own login: a second try comes from Admin. This
    # process is about to restart, so it keeps the slot (were it not to, the engine would
    # refuse with restart_needed: test_restore.py).
    h = await _admin_again(rt)
    form = _multipart(backup_files, **ADMIN_FORM)
    r = await rt.client.post("/api/v1/backup/restore", headers=h, **form)
    assert (r.status_code, r.json()["reason"]) == (409, "running")
    assert staged.read_text().strip() == MASTER_KEY

    broken[0] = False
    monkeypatch.delenv("FINPANEL_MASTER_KEY")
    reset_settings_cache()
    app = create_app()
    async with app.router.lifespan_context(app):
        assert app.state.master_key.key == base64.b64decode(MASTER_KEY)
    assert (rt.data / master_key.GENERATED_FILENAME).read_text().strip() == MASTER_KEY
    assert not staged.exists()
    assert not restore_gate.is_raised(rt.data)
    admin = scratch.admin_engine(rt.url)
    try:
        assert await scratch.leftovers(admin, scratch.live_name(rt.url)) == []
    finally:
        await admin.dispose()
    assert await household_name(rt.url) == "Before"
