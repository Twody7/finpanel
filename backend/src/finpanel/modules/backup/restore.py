"""Restoring a backup in place of this finpanel's database. Admin → Backups and a fresh
install's first screen both run it (`restore_router.py`).

The steps, each a reason to stop with nothing changed:
1. the key is a key, the first file a backup, the second its .hmac, and the HMAC matches;
2. a safety backup of the current data (`safety`, when the caller asks for one);
3. the worker is told to park (`core.restore_gate`);
4. the backup is loaded into a scratch database, by a restricted psql logged in as a throwaway
   role that owns that database alone (`scratch.add_loader`, `scratch.load`). Its Alembic
   revision must be one this release knows (newer: refused), and is migrated to head, as that
   role still. The load and the migrations get what is left of the deadline, no more: SQL that
   never ends is stopped, psql killed, and the restore refused with nothing changed. Then
   finpanel's role takes everything over, and the database must hold exactly the code the live
   one does (functions, triggers, rules, defaults…: `scratch.catalog`). Only
   then does finpanel's own role run anything in it: its data key must open with the key, its
   sessions go (they are the old machine's), and `backup.restored` joins its audit log;
5. a generated key is staged beside the current one; when it replaces that key and a safety
   copy was taken, the current key is kept for good as `master.key.before-restore-<the safety
   copy's timestamp>` (`master_key.keep_generated`): it is the only key that opens that copy;
6. once the worker has parked: the databases swap by rename, and the staged key goes in place,
   as one unit a cancelled request can't stop halfway.
The router then lets the api exit, and Docker starts it again on the restored data. All of it
runs within one deadline (`RESTORE_BUDGET_S`), below the proxy's.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import logging
import re
import time
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable, Coroutine
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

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
from finpanel.modules.backup.offsite import PENDING_KEY
from finpanel.modules.backup.service import _EXCEPTION_PREFIX, JOB_NAME, RESTORED_KEY, _text
from finpanel.modules.gdrive import service as gdrive_service
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings import service as settings_service

log = logging.getLogger("finpanel.backup")

MAX_BACKUP_BYTES = 200 * 1024 * 1024
RESTORE_RATE_PER_HOUR = 5
# The two routes that run a restore (restore_router.py). Each has its own 5 an hour: per IP for
# the setup route (main.py), per signed-in person for Admin's (guard.py).
RESTORE_PATHS = ("/api/v1/backup/restore", "/api/v1/setup/restore")
# The whole restore, from the request to the swap: below nginx's 600 s proxy_read_timeout, so
# the person always gets the answer (restart_required names the setting to change).
RESTORE_BUDGET_S = 540.0
# The least time left the swap and the key's adoption need. With less, the restore stops
# before the swap, with nothing changed.
SWAP_RESERVE_S = 30.0
# Each wait gets at most this much, and never more than what is left of the budget.
SAFETY_TIMEOUT_S = 300.0
WORKER_PARK_TIMEOUT_S = 300.0
_CHUNK = 256 * 1024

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
    "finpanel's database user isn't allowed to create databases and roles, which restoring needs "
    '(docs/guides/backups.md, "The database user"). Or restore with docker compose run --rm '
    "restore."
)
SAFETY_FAILED = (
    "The safety backup of your current data failed, so nothing was restored. {reason} Fix it "
    "in Admin → Backups, then restore again."
)
# A fresh install's restore (data kept by reset-account): no login yet, so no Admin to point to.
SAFETY_FAILED_SETUP = (
    "The safety backup of your current data failed, so nothing was restored. {reason} Check "
    "that finpanel can write to its backups folder, then restore again."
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
    "finpanel's worker didn't pause in time: a bank sync or backup may still be running. "
    "Nothing changed. Try again in a few minutes."
)
SCHEMA_DIFFERS = (
    "This backup holds database code finpanel doesn't have, so nothing was restored. Choose a "
    "backup finpanel made itself."
)
RESTART_NEEDED = (
    "A restore couldn't finish, and finpanel needs a restart to complete it. Restart finpanel "
    "(docker compose up -d --force-recreate api worker), then sign in again."
)
OUT_OF_TIME = (
    "The restore ran out of time before it could put your data in place, so nothing changed. "
    "Try again, or restore with docker compose run --rm restore instead (docs/guides/backups.md)."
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
    "schema_differs",
    "out_of_time",
    "restart_needed",
    "setup_done",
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


class RestoreStuck(Exception):  # noqa: N818 - named for the state it leaves
    """The swap could neither finish nor be undone: the restored database is live and
    `master.key.new` holds the key that opens it. The api's next start puts that key in place
    (`startup.settle_staged_key`) and completes the restore; until then a restore is refused
    (`restart_needed`) and the file is never removed."""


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


# Each takes the seconds it may use: what is left of the restore's budget, capped.
Gate = Callable[[float], Awaitable[bool]]
# The safety step returns its copy's file name (None when the run didn't record one).
Safety = Callable[[float], Awaitable[str | None]]
# Runs once the worker has parked, right before the swap: raises RestoreRefused to stop.
Check = Callable[[], Awaitable[None]]

# One api process runs restores; a second request while one runs is refused, never queued.
_LOCK = asyncio.Lock()
_SIDECAR_TEXT = re.compile(r"[0-9a-fA-F]{64}\s*")
_TAKEN = re.compile(r"([0-9]{8})-([0-9]{6})")
_SAFETY_COPY = re.compile(r"\Afinpanel-manual-([0-9]{8}-[0-9]{6}-[0-9]{6})\.sql\.enc\Z")


def kept_key_stamp(safety_copy: str | None, now: datetime) -> str:
    """The timestamp the replaced key is kept under: the safety copy's own, so the two pair up
    by name; the restore's time when the copy's name wasn't recorded."""
    match = _SAFETY_COPY.fullmatch(safety_copy or "")
    if match is not None:
        return match.group(1)
    return f"{now.astimezone(UTC):%Y%m%d-%H%M%S-%f}"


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
    """The plaintext, a chunk at a time; each read and decryption runs off the event loop."""
    with path.open("rb") as f:
        header = await asyncio.to_thread(f.read, fileformat.HEADER_LEN)
        decryptor = await asyncio.to_thread(fileformat.Decryptor, password, header)

        def step() -> bytes | None:
            chunk = f.read(_CHUNK)
            return decryptor.update(chunk) if chunk else None

        while (plain := await asyncio.to_thread(step)) is not None:
            yield plain
        yield decryptor.finish()


async def _check_revision(url: str) -> None:
    """`url` logs in as the loader role: the backup's own tables are read, and migrated, by the
    role that made them, never by finpanel's."""
    revision = await scratch.read_revision(url)
    if revision is None:
        raise RestoreRefused("not_finpanel", NOT_FINPANEL)
    if revision not in migrations.known_revisions():
        raise RestoreRefused("newer", NEWER, 409)
    if revision != migrations.head_revision():
        # alembic/env.py runs its own event loop: off this one.
        await asyncio.to_thread(migrations.run_migrations, url)


@dataclass(frozen=True)
class Actor:
    """Who asked for a restore, for the restored database's own audit line: the request's
    `backup.restore_started` is written to the database the swap replaces. The name is kept as
    well as the id, which the restored data may not hold; no one on the setup route."""

    user_id: uuid.UUID | None
    name: str | None
    ip: str | None


async def _prepare(
    url: str, key: bytes, files: RestoreFiles, via: str, now: datetime, by: Actor | None
) -> None:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with make_session_factory(engine)() as s:
            if not await settings_service.data_key_unwraps(s, key):
                raise RestoreRefused("key_mismatch", KEY_MISMATCH)
            await auth_service.drop_all_sessions(s)
            svc = settings_service.SettingsService(s, settings_service.DataKeyProvider(key))
            # A retry the backup was waiting on sends a file of the machine it came from: here
            # it would only end in a false "didn't reach Google Drive".
            await svc.unset(PENDING_KEY, None)
            # Admin → Backups warns once about the old machine sharing the Drive connection,
            # until someone dismisses it. It shows only while Drive is connected: without a
            # connection nobody could dismiss it, and it would surface on a Connect months
            # later. So none is set then, and one the backup carried goes too.
            if (await gdrive_service.status(svc)).connected:
                await svc.set(RESTORED_KEY, now.isoformat(), None)
            else:
                await svc.unset(RESTORED_KEY, None)
            metadata: dict[str, Any] = {"via": via, "taken_at": taken_at(files.name)}
            if by is not None and by.name is not None:
                metadata["by"] = by.name
            await audit(
                s,
                "backup.restored",
                actor_user_id=by.user_id if by is not None else None,
                target_type="backup",
                target_id=files.name[:200],
                metadata=metadata,
                ip=by.ip if by is not None else None,
            )
            await s.commit()
    finally:
        await engine.dispose()


@dataclass
class _State:
    # This run wrote `master.key.new`: the only one it may remove.
    staged: bool = False
    # The restored database is the live one.
    swapped: bool = False
    # The swap could neither finish nor be undone: `master.key.new` may be the only key file
    # that opens the live database, and nothing on the server is dropped.
    keep_staged: bool = False


class _Deadline:
    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._end = clock() + RESTORE_BUDGET_S

    def left(self) -> float:
        return self._end - self._clock()

    def allow(self, cap: float) -> float:
        """Seconds a wait may take: at most `cap`, and never into the swap's reserve. Refuses
        when nothing is left."""
        allowed = min(cap, self.left() - SWAP_RESERVE_S)
        if allowed <= 0:
            raise RestoreRefused("out_of_time", OUT_OF_TIME, 409)
        return allowed

    def check_swap(self) -> None:
        if self.left() < SWAP_RESERVE_S:
            raise RestoreRefused("out_of_time", OUT_OF_TIME, 409)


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
    before_swap: Check | None = None,
    now: datetime | None = None,
    clock: Callable[[], float] = time.monotonic,
    by: Actor | None = None,
) -> Outcome:
    """See the module docstring. Raises RestoreRefused, or RestoreStuck when the swap could
    neither finish nor be undone; anything else is a bug and leaves the live database as it was
    (a failure after the swap puts the live database back)."""
    if _LOCK.locked():
        raise RestoreRefused("running", RUNNING, 409)
    if master_key.staged_key_path(settings).exists():  # noqa: ASYNC240 - one stat
        # Only a restore that could neither finish nor be undone leaves one while the api runs
        # (each start settles any other): it may be the only key file that opens the live data.
        raise RestoreRefused("restart_needed", RESTART_NEEDED, 409)
    async with _LOCK:
        state = _State()
        try:
            return await _restore(
                files,
                key_text,
                settings,
                current,
                engine,
                gate,
                safety,
                via,
                before_swap,
                now,
                clock,
                state,
                by,
            )
        finally:
            # A staged key is a second copy of the key: a commit renamed it into place, and
            # every other way out of here removes the one this run staged, unless it is the
            # only key file that opens the live database.
            if state.staged and not state.keep_staged:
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
    before_swap: Check | None,
    now: datetime | None,
    clock: Callable[[], float],
    state: _State,
    by: Actor | None,
) -> Outcome:
    deadline = _Deadline(clock)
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
    now = now or datetime.now(UTC)
    admin = scratch.admin_engine(url)
    try:
        if not await scratch.can_create_databases(admin):
            raise RestoreRefused("no_createdb", NO_CREATEDB, 409)
        # The key a restore replaces opens the safety copy, and only it: when finpanel generated
        # that key (env and file keys are the person's own) and there is a safety copy (a fresh
        # install takes none), it is kept beside master.key, under the copy's timestamp.
        keep_as: str | None = None
        if safety is not None:
            copy = await safety(deadline.allow(SAFETY_TIMEOUT_S))
            if adopt and key != current.key:
                keep_as = kept_key_stamp(copy, now)
        deadline.allow(WORKER_PARK_TIMEOUT_S)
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
                keep_as=keep_as,
                via=via,
                before_swap=before_swap,
                now=now,
                deadline=deadline,
                state=state,
                by=by,
            )
        except BaseException:
            # A restored database that is live keeps the worker parked: the next start decides.
            if not state.swapped:
                restore_gate.lower_flag(settings.data_dir)
            raise
    finally:
        await admin.dispose()
    if adopt or key == current.key:
        # The data and its key are in place: a flag left raised is the next start's to lower
        # (startup.settle_flag), and never turns this restore into a "nothing changed".
        try:
            restore_gate.lower_flag(settings.data_dir)
        except OSError:
            log.warning(
                "could not lower the restore-in-progress flag: the restart lowers it",
                exc_info=True,
            )
        state_name: Literal["restarting", "restart_required"] = "restarting"
    else:
        # finpanel can't change FINPANEL_MASTER_KEY(_FILE): the worker stays parked until the
        # person sets it and restarts, and the api's next start lowers the flag.
        state_name = "restart_required"
    log.info("backup restored", extra={"via": via, "outcome": state_name})
    return Outcome(state_name, current.source)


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
    keep_as: str | None,
    via: str,
    before_swap: Check | None,
    now: datetime,
    deadline: _Deadline,
    state: _State,
    by: Actor | None,
) -> None:
    """Steps 4 to 6. The scratch database and the loader role are dropped on every way out but
    a finished swap (and the double failure, where nothing is dropped)."""
    name = scratch.scratch_name(live)
    role = scratch.loader_name(live)
    created = False
    try:
        await scratch.create(admin, name)
        created = True
        seconds = deadline.allow(RESTORE_BUDGET_S)
        await _load_as_loader(files, password, settings, admin, url, name, role, seconds)
        target = scratch.with_database(url, name)
        if await scratch.catalog(target) != await scratch.catalog(url):
            raise RestoreRefused("schema_differs", SCHEMA_DIFFERS)
        await _prepare(target, key, files, via, now, by)
        if adopt:
            # Before the write: a write that fails half way leaves a file this run must remove.
            state.staged = True
            master_key.stage(settings, key)
        if keep_as is not None:
            # Before the swap: a key-data volume that can't take the copy refuses the restore
            # while nothing has changed. Kept for good, whatever happens next.
            kept = master_key.keep_generated(settings, keep_as)
            log.info("kept the key this restore replaces", extra={"file": kept.name})
        if not await gate(deadline.allow(WORKER_PARK_TIMEOUT_S)):
            raise RestoreRefused("worker_busy", WORKER_BUSY, 409)
        if before_swap is not None:
            await before_swap()
        deadline.check_swap()
        await engine.dispose()
        await _to_the_end(
            _swap_in(admin, settings, live, name, scratch.old_name(live, now), adopt, state)
        )
    finally:
        if created and not state.swapped and not state.keep_staged:
            try:
                await scratch.drop(admin, name)
            except Exception:  # noqa: BLE001 - the next api start drops it (drop_leftovers)
                log.warning("could not drop the scratch database", exc_info=True)
        if not state.keep_staged:
            try:
                await scratch.drop_role(admin, role)
            except Exception:  # noqa: BLE001 - the next api start drops it (drop_leftovers)
                log.warning("could not drop the restore's loader role", exc_info=True)


async def _load_as_loader(
    files: RestoreFiles,
    password: bytes,
    settings: Settings,
    admin: AsyncEngine,
    url: str,
    name: str,
    role: str,
    seconds: float,
) -> None:
    """Loads, checks the revision and migrates as the loader role, within `seconds`, then hands
    the database to finpanel's role and drops the loader. On a failure the refusal is kept, and
    the clean-up is best effort (the caller drops the database, then the role).

    Past `seconds`, psql is killed (`scratch.load`'s clean-up) and a migration still running in
    its thread is left to fail: `remove_loader` ends the loader's sessions, and the caller drops
    the database. A thread can't be stopped, so that one outlives the refusal until its
    connection is ended; were it to reconnect in between, the loader role and the scratch
    database still go (`drop_role`, `drop` WITH FORCE), and the next start drops what remains."""
    loader_url = await scratch.add_loader(admin, url, name, role)
    try:
        try:
            async with asyncio.timeout(seconds):
                await _load_and_migrate(files, password, settings, loader_url)
        except TimeoutError:
            log.warning("restore ran out of time loading the backup", extra={"seconds": seconds})
            raise RestoreRefused("out_of_time", OUT_OF_TIME, 409) from None
    except BaseException:
        try:
            await scratch.remove_loader(admin, url, name, role)
        except Exception:  # noqa: BLE001 - the refusal is what the person needs to see
            log.warning("could not hand the scratch database back", exc_info=True)
        raise
    await scratch.remove_loader(admin, url, name, role)


async def _load_and_migrate(
    files: RestoreFiles, password: bytes, settings: Settings, loader_url: str
) -> None:
    try:
        async with contextlib.aclosing(_decrypted(files.backup, password)) as chunks:
            await scratch.load(settings.psql, loader_url, chunks)
    except scratch.LoadFailed as exc:
        if exc.other_user:
            raise RestoreRefused("other_user", OTHER_USER) from None
        raise RestoreRefused("load_failed", LOAD_FAILED) from None
    except ValueError:
        # Bad padding after a good HMAC: a truncated file, or one changed under us.
        raise RestoreRefused("wrong_key", WRONG_KEY) from None
    await _check_revision(loader_url)


async def _swap_in(
    admin: AsyncEngine,
    settings: Settings,
    live: str,
    name: str,
    old: str,
    adopt: bool,
    state: _State,
) -> None:
    """The swap and the key's adoption, or neither."""
    await scratch.swap(admin, live, name, old)
    state.swapped = True
    if not adopt:
        return
    try:
        master_key.commit_staged(settings)
    except BaseException:
        # The restored database is live, and the key file still holds the key that can't open
        # it: put the live database back rather than restart on that.
        log.error("could not put the restored key in place: undoing the restore")
        try:
            await scratch.swap_back(admin, live, old, name)
        except BaseException as exc:
            state.keep_staged = True
            log.critical(
                "could not undo the restore: the restored database is live, the replaced one "
                "is kept, and master.key.new holds the key that opens the live one; the next "
                "start completes the restore",
                extra={"kept": old},
            )
            if isinstance(exc, Exception):
                raise RestoreStuck from exc
            raise
        state.swapped = False
        raise


async def _to_the_end(work: Coroutine[Any, Any, None]) -> None:
    """Runs `work` in a task of its own, so cancelling the caller can't stop it halfway, and
    waits for it to end. Starlette's middleware cancels through anyio, which cancels every later
    await of a cancelled request: each such cancellation is held back until `work` has ended,
    then passed on."""
    task = asyncio.ensure_future(work)
    cancelled = False
    while not task.done():
        try:
            await asyncio.wait({task})
        except asyncio.CancelledError:
            cancelled = True
    if cancelled:
        if task.exception() is not None:
            log.warning("a cancelled restore's swap ended in an error", exc_info=task.exception())
        raise asyncio.CancelledError
    task.result()


def safety_backup(
    factory: async_sessionmaker[AsyncSession],
    poll: float = 2.0,
    *,
    via: Literal["admin", "setup"] = "admin",
) -> Safety:
    """Queues `backup.run` for the worker (the api never sees the backups folder) with
    `{"drive": false}`, so it stays on this machine. Waits up to the seconds it is given for
    it to succeed. A failure's copy ends with the next step `via` can reach: Admin → Backups,
    or (before sign-in) the backups folder."""
    failed = SAFETY_FAILED if via == "admin" else SAFETY_FAILED_SETUP

    async def run(seconds: float) -> str | None:
        async with factory() as s:
            queued = await jobs_service.enqueue(
                s, JOB_NAME, {"drive": False, "reason": "before_restore"}
            )
            await s.commit()
            run_id = queued.id
        deadline = time.monotonic() + seconds
        while True:
            await asyncio.sleep(poll)
            async with factory() as s:
                row = await jobs_service.get_run(s, run_id)
                status, error, meta = row.status, row.error, row.metadata_
            if status == "success":
                return _text(meta.get("file"))
            if status == "failed":
                reason = _EXCEPTION_PREFIX.sub("", error or "").strip() or "No reason was recorded."
                raise RestoreRefused("safety_failed", failed.format(reason=reason), 409)
            if time.monotonic() >= deadline:
                raise RestoreRefused(
                    "safety_failed", failed.format(reason="It didn't finish in time."), 409
                )

    return run


async def drop_leftovers(database_url: str, key: bytes) -> list[str]:
    """Drops what earlier restores left on the server: scratch databases and loader roles a
    crash left, and the replaced database kept until this start, but that one only when `key`
    (the master key this start resolved) opens the live database. Otherwise the replaced
    database may be the only one this key opens, and it stays. Best effort: a server where
    finpanel's user can't do it only logs it. Returns the databases dropped."""
    admin = scratch.admin_engine(database_url)
    try:
        live = scratch.live_name(database_url)
        if not await scratch.exists(admin, live):
            # A swap that failed half way: the `_old_` database may be the only copy of the data.
            log.error("the live database is missing: keeping what earlier restores left")
            return []
        names = await scratch.leftovers(admin, live)
        kept = [n for n in names if scratch.is_old(n)]
        if kept and await _live_opens(database_url, key):
            kept = []
        if kept:
            log.warning(
                "the live database doesn't open with this master key: keeping the database a "
                "restore replaced",
                extra={"kept": kept},
            )
        # Each on its own: one that can't go (another owner's, say) is logged, and never keeps
        # the others, nor the loader roles, there at every start.
        dropped: list[str] = []
        for name in (n for n in names if n not in kept):
            try:
                await scratch.drop(admin, name)
            except Exception:  # noqa: BLE001 - logged; the next start tries again
                log.warning(
                    "could not drop a database a restore left",
                    exc_info=True,
                    extra={"db": name, "sessions": await _sessions(admin, name)},
                )
            else:
                dropped.append(name)
        for role in await scratch.leftover_roles(admin, live):
            try:
                await scratch.drop_role(admin, role)
            except Exception:  # noqa: BLE001 - logged; the next start tries again
                log.warning(
                    "could not drop a restore's loader role", exc_info=True, extra={"role": role}
                )
        return dropped
    except Exception:  # noqa: BLE001 - never stop the api from starting over this
        log.warning("could not drop the databases earlier restores left", exc_info=True)
        return []
    finally:
        await admin.dispose()


async def _sessions(admin: AsyncEngine, name: str) -> list[str]:
    """The sessions on `name` for a warning; an empty list when they can't be read."""
    try:
        return await scratch.sessions(admin, name)
    except Exception:  # noqa: BLE001 - only a detail of the warning it is for
        return []


async def _live_opens(database_url: str, key: bytes) -> bool:
    engine = create_async_engine(database_url, poolclass=NullPool)
    try:
        async with make_session_factory(engine)() as s:
            return await settings_service.data_key_unwraps(s, key)
    except Exception:  # noqa: BLE001 - unreadable reads as "doesn't open": nothing is dropped
        log.warning("could not check the live database's data key", exc_info=True)
        return False
    finally:
        await engine.dispose()
