"""Restoring a backup in place of this finpanel's database. Admin → Backups and a fresh
install's first screen both run it (`restore_router.py`).

The steps, each a reason to stop with nothing changed:
1. the key is a key, the first file a backup, the second its .hmac, and the HMAC matches;
2. a safety backup of the current data (`safety`, when the caller asks for one);
3. the worker is told to park (`core.restore_gate`);
4. the backup is loaded into a scratch database. Its Alembic revision must be one this release
   knows (newer: refused), and is migrated to head. Its data key must open with the key. Its
   sessions go (they are the old machine's), and `backup.restored` joins its audit log;
5. a generated key is staged beside the current one;
6. once the worker has parked: the databases swap by rename, and the staged key goes in place.
The router then lets the api exit, and Docker starts it again on the restored data.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import logging
import re
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

from finpanel.core import master_key, migrations, restore_gate
from finpanel.core.audit import record as audit
from finpanel.core.config import Settings
from finpanel.core.db import make_session_factory
from finpanel.core.errors import AppError, BadRequest, Conflict
from finpanel.core.master_key import MasterKey, MasterKeySource
from finpanel.modules.auth import service as auth_service
from finpanel.modules.backup import fileformat, scratch
from finpanel.modules.backup.service import _EXCEPTION_PREFIX, JOB_NAME
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings import service as settings_service

log = logging.getLogger("finpanel.backup")

MAX_BACKUP_BYTES = 200 * 1024 * 1024
WORKER_PARK_TIMEOUT_S = 300.0
SAFETY_TIMEOUT_S = 600.0
RESTORE_RATE_PER_HOUR = 5
_CHUNK = 64 * 1024

RUNNING = "A restore is already running. Wait for it to finish, then reload this page."
NOT_A_KEY = (
    "That isn't a finpanel encryption key. Paste the whole key setup asked you to save: 44 "
    "characters ending in =."
)
NOT_A_BACKUP = "The first file isn't a finpanel backup. Choose the file that ends in .sql.enc."
NOT_A_SIDECAR = (
    "The second file isn't the backup's .hmac. Choose the file that ends in .sql.enc.hmac, "
    "saved beside the backup."
)
WRONG_KEY = (
    "This key doesn't open this backup, or the file is damaged. Check you chose the .sql.enc "
    "with its .hmac and pasted the whole key."
)
TOO_LARGE = (
    "This backup is over 200 MB, more than finpanel restores from the browser. Restore it with "
    "docker compose run --rm restore instead (docs/guides/backups.md)."
)
NO_CREATEDB = (
    "finpanel's database user can't create databases, which restoring needs. Use the database "
    "user docker-compose.yml creates, or restore with docker compose run --rm restore."
)
SAFETY_FAILED = (
    "The safety backup of your current data failed, so nothing was restored. {reason} Fix it "
    "in Admin → Backups, then restore again."
)
NOT_FINPANEL = "This backup holds no finpanel database. Choose a backup finpanel made."
NEWER = "This backup is from a newer finpanel. Update finpanel first, then restore."
LOAD_FAILED = (
    "The backup couldn't be loaded, so nothing changed. The api's log has the database's reason "
    "(docker compose logs api)."
)
OTHER_USER = (
    "This backup belongs to another database user. Set POSTGRES_USER in .env to the one the old "
    "machine used, run docker compose up -d, then restore again."
)
KEY_MISMATCH = "This key doesn't match this backup."
WORKER_BUSY = (
    "finpanel's worker didn't pause within 5 minutes: a bank sync or backup may still be "
    "running. Nothing changed. Try again in a few minutes."
)

RefusalReason = Literal[
    "running",
    "not_a_key",
    "not_a_backup",
    "not_a_sidecar",
    "wrong_key",
    "too_large",
    "no_createdb",
    "safety_failed",
    "not_finpanel",
    "newer",
    "load_failed",
    "other_user",
    "key_mismatch",
    "worker_busy",
]


class RestoreRefused(Exception):  # noqa: N818 - named for what the page shows: a refusal
    """A restore that stopped with nothing changed, worded for the page (`reason` for code)."""

    def __init__(self, reason: RefusalReason, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.reason = reason
        self.message = message
        self.status = status

    def as_app_error(self) -> AppError:
        cls = Conflict if self.status == 409 else BadRequest
        return cls(self.message, extra={"reason": self.reason})


@dataclass(frozen=True)
class RestoreFiles:
    backup: Path
    sidecar: Path
    # The .sql.enc's name as the person's browser sent it: for the audit log only, never a path.
    name: str


@dataclass(frozen=True)
class Outcome:
    state: Literal["restarting", "restart_required"]
    key_source: MasterKeySource


Gate = Callable[[], Awaitable[bool]]
Safety = Callable[[], Awaitable[None]]

# One api process runs restores; a second request while one runs is refused, never queued.
_LOCK = asyncio.Lock()
_SIDECAR_TEXT = re.compile(r"[0-9a-fA-F]{64}\s*")
_TAKEN = re.compile(r"([0-9]{8})-([0-9]{6})")


def taken_at(name: str) -> str | None:
    """When the backup was taken, from its name (UTC), for the audit log."""
    match = _TAKEN.search(name)
    if match is None:
        return None
    try:
        when = datetime.strptime("".join(match.groups()), "%Y%m%d%H%M%S")
    except ValueError:
        return None
    return when.replace(tzinfo=UTC).isoformat()


def _check_files(files: RestoreFiles, password: bytes) -> None:
    with files.backup.open("rb") as f:
        if f.read(len(fileformat.MAGIC)) != fileformat.MAGIC:
            raise RestoreRefused("not_a_backup", NOT_A_BACKUP)
    with files.sidecar.open("rb") as f:
        sidecar = f.read(200).decode("ascii", "replace")
    if not _SIDECAR_TEXT.fullmatch(sidecar):
        raise RestoreRefused("not_a_sidecar", NOT_A_SIDECAR)
    if not fileformat.sidecar_matches(files.backup, sidecar, password):
        raise RestoreRefused("wrong_key", WRONG_KEY)


async def _decrypted(path: Path, password: bytes) -> AsyncGenerator[bytes, None]:
    with path.open("rb") as f:
        header = f.read(fileformat.HEADER_LEN)
        decryptor = await asyncio.to_thread(fileformat.Decryptor, password, header)
        while chunk := f.read(_CHUNK):
            yield decryptor.update(chunk)
        yield decryptor.finish()


async def _check_revision(url: str) -> None:
    revision = await scratch.read_revision(url)
    if revision is None:
        raise RestoreRefused("not_finpanel", NOT_FINPANEL)
    if revision not in migrations.known_revisions():
        raise RestoreRefused("newer", NEWER, 409)
    if revision != migrations.head_revision():
        # alembic/env.py runs its own event loop: off this one.
        await asyncio.to_thread(migrations.run_migrations, url)


async def _prepare(url: str, key: bytes, files: RestoreFiles, via: str) -> None:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with make_session_factory(engine)() as s:
            if not await settings_service.data_key_unwraps(s, key):
                raise RestoreRefused("key_mismatch", KEY_MISMATCH)
            await auth_service.drop_all_sessions(s)
            await audit(
                s,
                "backup.restored",
                actor_user_id=None,
                target_type="backup",
                target_id=files.name[:200],
                metadata={"via": via, "taken_at": taken_at(files.name)},
            )
            await s.commit()
    finally:
        await engine.dispose()


async def restore(
    files: RestoreFiles,
    key_text: str,
    *,
    settings: Settings,
    current: MasterKey,
    engine: AsyncEngine,
    gate: Gate,
    safety: Safety | None,
    via: Literal["admin", "setup"],
    now: datetime | None = None,
) -> Outcome:
    """See the module docstring. Raises RestoreRefused; anything else is a bug and leaves the
    live database as it was (a failure after the swap puts the live database back)."""
    if _LOCK.locked():
        raise RestoreRefused("running", RUNNING, 409)
    async with _LOCK:
        try:
            return await _restore(
                files, key_text, settings, current, engine, gate, safety, via, now
            )
        finally:
            # A staged key is a second copy of the key: a commit renamed it into place, and
            # every other way out of here removes it (with any an earlier crash left).
            try:
                master_key.discard_staged(settings)
            except OSError:
                log.warning("could not remove the staged key file", exc_info=True)


async def _restore(
    files: RestoreFiles,
    key_text: str,
    settings: Settings,
    current: MasterKey,
    engine: AsyncEngine,
    gate: Gate,
    safety: Safety | None,
    via: Literal["admin", "setup"],
    now: datetime | None,
) -> Outcome:
    try:
        key = master_key.parse(key_text)
    except ValueError:
        raise RestoreRefused("not_a_key", NOT_A_KEY) from None
    password = fileformat.password_for(base64.b64encode(key).decode())
    await asyncio.to_thread(_check_files, files, password)
    url = settings.database_url.get_secret_value()
    live = scratch.live_name(url)
    # Only a key finpanel generated is finpanel's to replace. FINPANEL_MASTER_KEY(_FILE) is the
    # operator's: nothing is staged or written for it.
    adopt = current.source == "generated"
    admin = scratch.admin_engine(url)
    try:
        if not await scratch.can_create_databases(admin):
            raise RestoreRefused("no_createdb", NO_CREATEDB, 409)
        if safety is not None:
            await safety()
        restore_gate.raise_flag(settings.data_dir)
        try:
            await _load_and_swap(
                files,
                key,
                password,
                settings=settings,
                engine=engine,
                gate=gate,
                admin=admin,
                url=url,
                live=live,
                adopt=adopt,
                via=via,
                now=now or datetime.now(UTC),
            )
        except BaseException:
            restore_gate.lower_flag(settings.data_dir)
            raise
    finally:
        await admin.dispose()
    if adopt or key == current.key:
        restore_gate.lower_flag(settings.data_dir)
        state: Literal["restarting", "restart_required"] = "restarting"
    else:
        # finpanel can't change FINPANEL_MASTER_KEY(_FILE): the worker stays parked until the
        # person sets it and restarts, and the api's next start lowers the flag.
        state = "restart_required"
    log.info("backup restored", extra={"via": via, "outcome": state})
    return Outcome(state, current.source)


async def _load_and_swap(
    files: RestoreFiles,
    key: bytes,
    password: bytes,
    *,
    settings: Settings,
    engine: AsyncEngine,
    gate: Gate,
    admin: AsyncEngine,
    url: str,
    live: str,
    adopt: bool,
    via: str,
    now: datetime,
) -> None:
    """Steps 4 to 6. The scratch database is dropped on every way out but a finished swap."""
    name = scratch.scratch_name(live)
    created = False
    try:
        await scratch.create(admin, name)
        created = True
        target = scratch.with_database(url, name)
        try:
            async with contextlib.aclosing(_decrypted(files.backup, password)) as chunks:
                await scratch.load(settings.psql, target, chunks)
        except scratch.LoadFailed as exc:
            if exc.other_user:
                raise RestoreRefused("other_user", OTHER_USER) from None
            raise RestoreRefused("load_failed", LOAD_FAILED) from None
        except ValueError:
            # Bad padding after a good HMAC: the file changed under us.
            raise RestoreRefused("wrong_key", WRONG_KEY) from None
        await _check_revision(target)
        await _prepare(target, key, files, via)
        if adopt:
            master_key.stage(settings, key)
        if not await gate():
            raise RestoreRefused("worker_busy", WORKER_BUSY, 409)
        await engine.dispose()
        old = scratch.old_name(live, now)
        await scratch.swap(admin, live, name, old)
        created = False
        if adopt:
            try:
                master_key.commit_staged(settings)
            except BaseException:
                # The restored database is live, and the key file still holds the key that
                # can't open it: put the live database back rather than restart on that.
                log.error("could not put the restored key in place: undoing the restore")
                try:
                    await scratch.swap_back(admin, live, old, name)
                except BaseException:
                    log.critical(
                        "could not undo the restore: the restored database is live, the "
                        "replaced one is kept",
                        extra={"kept": old},
                    )
                    raise
                created = True
                raise
    finally:
        if created:
            try:
                await scratch.drop(admin, name)
            except Exception:  # noqa: BLE001 - the next api start drops it (drop_leftovers)
                log.warning("could not drop the scratch database", exc_info=True)


def safety_backup(
    factory: async_sessionmaker[AsyncSession],
    timeout: float = SAFETY_TIMEOUT_S,
    poll: float = 2.0,
) -> Safety:
    """Queues `backup.run` for the worker (the api never sees the backups folder) with
    `{"drive": false}`, so it stays on this machine. Waits for it to succeed."""

    async def run() -> None:
        async with factory() as s:
            queued = await jobs_service.enqueue(
                s, JOB_NAME, {"drive": False, "reason": "before_restore"}
            )
            await s.commit()
            run_id = queued.id
        deadline = time.monotonic() + timeout
        while True:
            await asyncio.sleep(poll)
            async with factory() as s:
                row = await jobs_service.get_run(s, run_id)
                status, error = row.status, row.error
            if status == "success":
                return
            if status == "failed":
                reason = _EXCEPTION_PREFIX.sub("", error or "").strip() or "No reason was recorded."
                raise RestoreRefused("safety_failed", SAFETY_FAILED.format(reason=reason), 409)
            if time.monotonic() >= deadline:
                raise RestoreRefused(
                    "safety_failed",
                    SAFETY_FAILED.format(reason="It didn't finish within 10 minutes."),
                    409,
                )

    return run


async def drop_leftovers(database_url: str) -> list[str]:
    """Drops what earlier restores left on the server: the replaced database kept until this
    start, and a scratch database a crash left. This is best effort: a server where finpanel's
    user can't do it only logs it."""
    admin = scratch.admin_engine(database_url)
    try:
        live = scratch.live_name(database_url)
        if not await scratch.exists(admin, live):
            # A swap that failed half way: the `_old_` database may be the only copy of the data.
            log.error("the live database is missing: keeping what earlier restores left")
            return []
        names = await scratch.leftovers(admin, live)
        for name in names:
            await scratch.drop(admin, name)
        return names
    except Exception:  # noqa: BLE001 - never stop the api from starting over this
        log.warning("could not drop the databases earlier restores left", exc_info=True)
        return []
    finally:
        await admin.dispose()
