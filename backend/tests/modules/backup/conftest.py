"""Helpers for the backup tests: an independent decryption, so the tests never trust the
code under test to check itself, and the values the backup tests share."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import secrets
import shlex
import shutil
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import text
from testcontainers.postgres import PostgresContainer

from finpanel.core.config import Settings, get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.migrations import run_migrations
from finpanel.modules.auth.models import Session
from finpanel.modules.auth.service import create_user
from finpanel.modules.backup import scratch, service
from finpanel.modules.backup.restore import RestoreFiles
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.models import Setting
from finpanel.modules.settings.service import DataKeyProvider, SettingsService
from finpanel.worker.runner import JobContext
from tests.conftest import PASSWORD as LOGIN_PASSWORD
from tests.modules.expenses.conftest import csrf  # noqa: F401 (re-exported for this package)
from tests.modules.gdrive.conftest import fake_drive  # noqa: F401 (a fixture for this package)

# The backup password of an invented key (test_fileformat's KEY_TEXT): sha256 hex of its text.
PASSWORD = b"9d7032a81a4759803fd46d974e594bcd4f7a3b8a5c07270e58e9e12c14fd4cf0"


def decrypt(password: bytes, blob: bytes) -> bytes:
    """What `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -salt` does with the file.

    The key and IV are derived here, not with `fileformat.derive`."""
    assert blob[:8] == b"Salted__", "missing the Salted__ header"
    material = hashlib.pbkdf2_hmac("sha256", password, blob[8:16], 600_000, dklen=48)
    decryptor = Cipher(algorithms.AES(material[:32]), modes.CBC(material[32:])).decryptor()
    unpadder = padding.PKCS7(128).unpadder()
    padded = decryptor.update(blob[16:]) + decryptor.finalize()
    return unpadder.update(padded) + unpadder.finalize()


async def chunks(*parts: bytes) -> AsyncIterator[bytes]:
    for part in parts:
        yield part


def fake_pg_dump(folder: Path, body: str) -> Path:
    """A shell script standing in for pg_dump: real process, no network, invented output."""
    folder.mkdir(parents=True, exist_ok=True)
    script = folder / "pg_dump"
    script.write_text(f"#!/bin/sh\n{body}\n")
    script.chmod(0o700)
    return script


def job_ctx(app: FastAPI, folder: Path, pg_dump: Path, **overrides: Any) -> JobContext:
    """The worker's context, pointed at a test folder and a stand-in pg_dump."""
    settings = app.state.settings.model_copy(
        update={"backups_path": folder, "pg_dump": str(pg_dump), **overrides}
    )
    return JobContext(app.state.session_factory, settings, app.state.data_keys)


async def add_run(
    app: FastAPI,
    status: str,
    *,
    created_ago: timedelta,
    finished_ago: timedelta | None = None,
    error: str | None = None,
    meta: dict[str, Any] | None = None,
    job: str = "backup.run",
) -> None:
    now = datetime.now(UTC)
    async with app.state.session_factory() as s:
        s.add(
            JobRun(
                job_name=job,
                status=status,
                created_at=now - created_ago,
                started_at=None if status == "queued" else now - created_ago,
                finished_at=None if finished_ago is None else now - finished_ago,
                error=error,
                metadata_=meta or {},
            )
        )
        await s.commit()


async def store_raw(app: FastAPI, key: str, value: object, *, ago: timedelta | None = None) -> None:
    """Writes a setting as an older release or a hand edit might have, past its validator,
    stored `ago` before now (default: now)."""
    async with app.state.session_factory() as s:
        row = Setting(key=key, value_plain=value, is_secret=False)
        if ago is not None:
            row.created_at = row.updated_at = datetime.now(UTC) - ago
        s.add(row)
        await s.commit()


def docker_pg_tool(folder: Path, container_id: str, tool: str) -> Path:
    """`tool` (psql or pg_dump), run inside the test database's own container. It is the same
    PostgreSQL 16 the api image pins. It gets the libpq variables finpanel passes, plus only
    what the docker CLI itself needs to find the daemon."""
    docker = shutil.which("docker")
    assert docker, "the backup tests need the docker CLI, as testcontainers does"
    keep = {
        k: os.environ[k]
        for k in ("HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG")
        if k in os.environ
    }
    exports = "".join(f"export {k}={shlex.quote(v)}\n" for k, v in keep.items())
    script = folder / tool
    script.write_text(
        "#!/bin/sh\n"
        + exports
        # `-e PGPASSWORD` alone: docker copies the value from this environment, so it never
        # sits on an argv `ps` shows.
        + f"exec {shlex.quote(docker)} exec -i -e PGPASSWORD {container_id} "
        + f'{tool} -h 127.0.0.1 -p 5432 -U "$PGUSER" -d "$PGDATABASE" "$@"\n'
    )
    script.chmod(0o700)
    return script


@dataclass(frozen=True)
class PgTools:
    psql: Path
    pg_dump: Path


@pytest.fixture
def pg_tools(tmp_path: Path, pg_container: PostgresContainer) -> PgTools:
    folder = tmp_path / "bin"
    folder.mkdir()
    cid = pg_container.get_wrapped_container().id
    return PgTools(docker_pg_tool(folder, cid, "psql"), docker_pg_tool(folder, cid, "pg_dump"))


@pytest.fixture
async def restore_db(pg_url: str) -> AsyncIterator[Callable[[], Awaitable[str]]]:
    """Makes migrated databases on the test server, `rt_<hex>_<n>`, for a restore to replace.
    Afterwards it drops all of them, and what a swap left (`…_old_…`, `…_restore_…`). The
    session's own database is never swapped."""
    prefix = f"rt_{secrets.token_hex(4)}"
    admin = scratch.admin_engine(pg_url)
    made = 0

    async def make() -> str:
        nonlocal made
        made += 1
        name = f"{prefix}_{made}"
        await scratch.create(admin, name)
        url = scratch.with_database(pg_url, name)
        await asyncio.to_thread(run_migrations, url)
        return url

    yield make
    async with admin.connect() as c:
        names = (
            await c.execute(
                text("select datname from pg_database where datname like :p"),
                {"p": f"{prefix}%"},
            )
        ).scalars()
        doomed = list(names)
    for name in doomed:
        await scratch.drop(admin, name)
    await admin.dispose()


async def seed(url: str, data_key_text: str, *, household: str = "Before") -> None:
    """A household, a login, a secret encrypted under `data_key_text` and a live session."""
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            h = Household(name=household)
            s.add(h)
            await s.flush()
            user = await create_user(s, h.id, "dave", LOGIN_PASSWORD)
            keys = DataKeyProvider(base64.b64decode(data_key_text))
            await SettingsService(s, keys).set(
                "pricing.coingecko.api_key", "invented-key-1234", None
            )
            later = datetime.now(UTC) + timedelta(hours=1)
            s.add(
                Session(
                    user_id=user.id,
                    token_hash="t" * 64,
                    csrf_token="c",
                    expires_at=later,
                    idle_expires_at=later,
                    last_seen_at=datetime.now(UTC),
                )
            )
            await s.commit()
    finally:
        await engine.dispose()


async def take_backup(
    url: str,
    folder: Path,
    key_text: str,
    pg_dump: Path,
    payload: dict[str, Any] | None = None,
) -> RestoreFiles:
    """A real `backup.run` of `url`, encrypted with `key_text`'s password (`payload` as the job
    gets it: `{"reason": "before_restore"}` makes a restore's safety copy)."""
    await asyncio.to_thread(folder.mkdir, parents=True, exist_ok=True)
    settings = get_settings().model_copy(
        update={
            "database_url": SecretStr(url),
            "backups_path": folder,
            "pg_dump": str(pg_dump),
            "master_key": SecretStr(key_text),
            "master_key_file": None,
        }
    )
    engine = make_engine(url)
    try:
        ctx = JobContext(
            make_session_factory(engine), settings, DataKeyProvider(base64.b64decode(key_text))
        )
        result = await service.run_backup(ctx, payload or {"drive": False})
    finally:
        await engine.dispose()
    name = str(result["file"])
    return RestoreFiles(folder / name, folder / f"{name}.hmac", name)


def restore_settings(url: str, data_dir: Path, psql: Path) -> Settings:
    return get_settings().model_copy(
        update={
            "database_url": SecretStr(url),
            "data_dir": data_dir,
            "psql": str(psql),
            "master_key": None,
        }
    )


async def instant_gate(seconds: float) -> bool:
    """A worker that parks at once."""
    return True


async def household_name(url: str) -> str | None:
    engine = make_engine(url)
    try:
        async with engine.connect() as c:
            return (await c.execute(text("select name from household"))).scalar_one_or_none()
    finally:
        await engine.dispose()


@dataclass(frozen=True)
class AppRole:
    """A limited role made by `dbrole.ensure` for one test, as db-init makes finpanel_app."""

    name: str
    password_file: Path

    def url(self, superuser_url: str) -> str:
        """The URL `superuser_url`'s database is reached at as this role, password included."""
        return scratch.with_role(superuser_url, self.name, self.password_file.read_text().strip())

    async def switch(self, superuser_url: str) -> str:
        """Hands `superuser_url`'s database to this role (db-init's work); returns its URL."""
        from finpanel.modules.backup import dbrole

        await dbrole.ensure(
            superuser_url,
            scratch.with_role(superuser_url, self.name, None),
            self.password_file,
        )
        return self.url(superuser_url)


@pytest.fixture
async def app_role(pg_url: str, tmp_path: Path) -> AsyncIterator[AppRole]:
    """A role of this test's own (roles are the whole server's, which xdist workers share).
    Afterwards the databases it owns go, then the loader roles it made, then itself."""
    role = AppRole(f"app_{secrets.token_hex(4)}", tmp_path / "keydata" / "database.password")
    role.password_file.parent.mkdir(mode=0o700)
    yield role
    admin = scratch.admin_engine(pg_url)
    try:
        async with admin.connect() as c:
            owned = (
                await c.execute(
                    text(
                        "select datname from pg_database d join pg_roles r on r.oid = d.datdba "
                        "where r.rolname = :r"
                    ),
                    {"r": role.name},
                )
            ).scalars()
            doomed = list(owned)
            # What it owns in databases it doesn't (a superuser's left closed, say).
            holding = (
                await c.execute(
                    text(
                        "select distinct d.datname from pg_shdepend s "
                        "join pg_database d on d.oid = s.dbid "
                        "join pg_roles r on r.oid = s.refobjid where r.rolname = :r"
                    ),
                    {"r": role.name},
                )
            ).scalars()
            elsewhere = [name for name in holding if name not in doomed]
        for name in doomed:
            await scratch.drop(admin, name)
        for name in elsewhere:
            async with admin.connect() as c:
                await c.execute(text(f'ALTER DATABASE "{name}" ALLOW_CONNECTIONS true'))
            inside = make_engine(scratch.with_database(pg_url, name))
            try:
                async with inside.begin() as c:
                    await c.execute(text(f'REASSIGN OWNED BY "{role.name}" TO CURRENT_USER'))
                    await c.execute(text(f'DROP OWNED BY "{role.name}"'))
            finally:
                await inside.dispose()
        await scratch.drop_role(admin, role.name)
    finally:
        await admin.dispose()
