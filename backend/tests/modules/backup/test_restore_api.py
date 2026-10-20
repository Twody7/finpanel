from __future__ import annotations

import asyncio
import base64
import contextlib
import logging
import tempfile
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core import master_key, restore_gate
from finpanel.core.audit import AuditLog
from finpanel.core.config import reset_settings_cache
from finpanel.main import create_app
from finpanel.modules.auth.service import create_user
from finpanel.modules.backup import restore_router, scratch, uploads
from finpanel.modules.backup.deps import restarter, safety, worker_gate
from finpanel.modules.backup.restore import RestoreFiles
from finpanel.modules.household.models import Household
from tests.conftest import BOOTSTRAP_TOKEN, MASTER_KEY, PASSWORD
from tests.modules.backup.conftest import (
    PgTools,
    household_name,
    instant_gate,
    seed,
    take_backup,
)

MakeDb = Callable[[], Awaitable[str]]
OTHER_KEY = base64.b64encode(b"\x02" * 32).decode()


@dataclass
class Rt:
    url: str
    app: FastAPI
    client: httpx.AsyncClient
    restarts: list[int] = field(default_factory=list)
    safety_runs: list[int] = field(default_factory=list)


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
    once, and the restart and the safety backup are recorded, not run."""
    url = await restore_db()
    monkeypatch.setenv("DATABASE_URL", url)
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("FINPANEL_PSQL", str(pg_tools.psql))
    reset_settings_cache()
    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            box = Rt(url, app, c)

            async def recorded_safety(seconds: float) -> None:
                box.safety_runs.append(1)

            app.dependency_overrides[worker_gate] = lambda: instant_gate
            app.dependency_overrides[restarter] = lambda: lambda: box.restarts.append(1)
            app.dependency_overrides[safety] = lambda: recorded_safety
            yield box


def _multipart(files: RestoreFiles, **fields: str) -> dict[str, Any]:
    return {
        "files": {
            "backup": (files.name, files.backup.read_bytes(), "application/octet-stream"),
            "sidecar": (f"{files.name}.hmac", files.sidecar.read_bytes(), "text/plain"),
        },
        "data": fields,
    }


async def _setup_restore(rt: Rt, files: RestoreFiles, **over: str) -> httpx.Response:
    fields = {"key": MASTER_KEY, "setup_token": BOOTSTRAP_TOKEN, **over}
    return await rt.client.post("/api/v1/setup/restore", **_multipart(files, **fields))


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
    assert rt.restarts == [1]  # after the response went out
    assert rt.safety_runs == []  # nothing here to keep
    assert await household_name(rt.url) == "Before"
    assert MASTER_KEY not in caplog.text and MASTER_KEY[:20] not in caplog.text


@pytest.mark.parametrize("token", ["", "wrong-token", "é-not-ascii"])
async def test_without_the_setup_token_nothing_happens(
    rt: Rt, backup_files: RestoreFiles, token: str
) -> None:
    r = await _setup_restore(rt, backup_files, setup_token=token)
    assert r.status_code == 403
    assert await household_name(rt.url) is None and rt.restarts == []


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


async def test_the_setup_route_takes_five_tries_an_hour(rt: Rt, backup_files: RestoreFiles) -> None:
    codes = [
        (await _setup_restore(rt, backup_files, setup_token="wrong")).status_code for _ in range(6)
    ]
    assert codes == [403] * 5 + [429]


async def test_an_oversized_backup_is_refused_and_its_temp_dir_goes(
    rt: Rt, backup_files: RestoreFiles, monkeypatch: pytest.MonkeyPatch
) -> None:
    made: list[Path] = []
    real = tempfile.mkdtemp

    def recording(**kw: Any) -> str:
        path = real(**kw)
        made.append(Path(path))
        return path

    monkeypatch.setattr(uploads.tempfile, "mkdtemp", recording)
    monkeypatch.setattr(uploads, "MAX_BACKUP_BYTES", 100)
    r = await _setup_restore(rt, backup_files)
    assert (r.status_code, r.json()["reason"]) == (400, "too_large")
    assert made and not made[0].exists()


async def _admin(rt: Rt) -> dict[str, str]:
    async with rt.app.state.session_factory() as s:
        h = Household(name="After")
        s.add(h)
        await s.flush()
        await create_user(s, h.id, "dave", PASSWORD)
        await s.commit()
    r = await rt.client.post("/api/v1/auth/login", json={"username": "dave", "password": PASSWORD})
    assert r.status_code == 200
    token = (await rt.client.get("/api/v1/auth/session")).json()["csrf_token"]
    return {"X-CSRF-Token": token}


async def test_admin_restore_needs_the_password_and_the_typed_confirmation(
    rt: Rt, backup_files: RestoreFiles
) -> None:
    h = await _admin(rt)
    base = {"key": MASTER_KEY, "password": PASSWORD, "confirm": "replace everything"}

    async def post(**over: str) -> httpx.Response:
        form = _multipart(backup_files, **{**base, **over})
        return await rt.client.post("/api/v1/backup/restore", headers=h, **form)

    r = await post(confirm="replace")
    assert (r.status_code, r.json()["reason"]) == (400, "confirm")
    r = await post(password="not-it")
    assert (r.status_code, r.json()["reason"]) == (400, "password")
    async with rt.app.state.session_factory() as s:
        refused = (
            await s.execute(select(AuditLog).where(AuditLog.action == "backup.restore_refused"))
        ).scalar_one()
        assert refused.metadata_ == {"reason": "password"}
    assert await household_name(rt.url) == "After" and rt.safety_runs == []
    r = await post(confirm="  Replace Everything ")
    assert r.status_code == 202, r.text
    assert rt.safety_runs == [1] and rt.restarts == [1]
    assert await household_name(rt.url) == "Before"


async def test_admin_restore_needs_a_session_and_csrf(rt: Rt, backup_files: RestoreFiles) -> None:
    form = _multipart(backup_files, key=MASTER_KEY, password=PASSWORD, confirm="replace everything")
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
    assert not restore_gate.is_raised(rt.app.state.settings.data_dir)
    async with rt.app.state.session_factory() as s:
        refused = (
            await s.execute(select(AuditLog).where(AuditLog.action == "backup.restore_refused"))
        ).scalar_one()
        assert refused.metadata_ == {"reason": "wrong_key"}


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


# Beyond the brief: the outcome a person must act on, a request that goes away mid-restore,
# and an error that isn't a refusal.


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
    assert rt.restarts == []
    assert restore_gate.is_raised(rt.app.state.settings.data_dir)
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
    release.set()
    await asyncio.wait_for(asyncio.gather(*restore_router.running()), 60)
    assert await household_name(rt.url) == "Before"
    assert rt.restarts == [1]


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
    assert not restore_gate.is_raised(rt.app.state.settings.data_dir)
