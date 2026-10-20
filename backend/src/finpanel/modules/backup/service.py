"""Automatic backups: the `backup.run` job, its settings, and how its schedule reads them.

Every backup this job writes is automatic, whether its slot or Run now queued it: it gets a
`finpanel-auto-…` name and counts towards `backup.keep`. The one exception is the safety copy a
restore queues first (`{"reason": "before_restore"}`): a `finpanel-manual-…` file that nothing
prunes, so the data it holds can always be restored.
"""

from __future__ import annotations

import logging
import os
import re
import uuid
from collections.abc import Callable
from contextlib import aclosing
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final, Literal

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core import master_key
from finpanel.core.config import Settings
from finpanel.core.schedule import next_slot, period
from finpanel.modules.backup import dump, offsite, writer
from finpanel.modules.backup.errors import (
    KEY_NOT_CANONICAL,
    KEY_ONLY_IN_FILE,
    KEY_UNREADABLE,
    PG_DUMP_NOT_ABSOLUTE,
    BackupError,
)
from finpanel.modules.backup.fileformat import password_for
from finpanel.modules.backup.schemas import BackupRunOut, BackupSettingKey, BackupStatusOut
from finpanel.modules.gdrive import service as gdrive_service
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.settings.service import SettingsService

if TYPE_CHECKING:
    from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.backup")

JOB_NAME = "backup.run"
SCHEDULE_KEY: Final = "backup.schedule"
TIME_KEY: Final = "backup.time"
KEEP_KEY: Final = "backup.keep"
# When a restore put a backup in place (ISO 8601): Admin → Backups warns about the old machine
# until someone dismisses it (DELETE /backup/restore-notice).
RESTORED_KEY: Final = "backup.restored_at"
SCHEDULES = ("off", "daily", "weekly")
WEEKLY_ON = "sun"
DEFAULT_SCHEDULE = "daily"
DEFAULT_TIME = "03:00"
DEFAULT_KEEP = 14
# [0-9], not \d, which takes any script's digits; matched with fullmatch, so "03:00\n" fails.
_TIME = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")


def validate_schedule(value: Any) -> None:
    if not isinstance(value, str) or value not in SCHEDULES:
        raise ValueError(f"must be one of {', '.join(SCHEDULES)}")


def validate_time(value: Any) -> None:
    if not isinstance(value, str) or not _TIME.fullmatch(value):
        raise ValueError("must be a time from 00:00 to 23:59, written HH:MM")


def validate_keep(value: Any) -> None:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 365:
        raise ValueError("must be a whole number between 1 and 365")


def trigger_for(schedule: str, time: str) -> dict[str, Any] | None:
    """The job's trigger in `core/schedule.py`'s shape (UTC), or None when it is off.

    Raises ValueError for a schedule or time the validators refuse.
    """
    validate_schedule(schedule)
    validate_time(time)
    if schedule == "off":
        return None
    hour, minute = (int(part) for part in time.split(":"))
    trigger: dict[str, Any] = {"trigger": "cron", "hour": hour, "minute": minute}
    if schedule == "weekly":
        trigger["day_of_week"] = WEEKLY_ON
    return trigger


# The keys whose invalid stored value has been logged. The worker reads the schedule every
# minute, so each is logged once per process until it reads valid again, not every minute;
# GET /backup/status lists them for as long as they stay invalid.
_warned: set[str] = set()


async def _valid(
    svc: SettingsService, key: str, validate: Callable[[Any], None], default: Any
) -> tuple[Any, bool]:
    """The stored value and True, or the default and False when what is stored no longer
    passes the validator (an older release's value, a hand edit): never an exception."""
    value = await svc.get(key)
    try:
        validate(value)
    except ValueError:
        if key not in _warned:
            _warned.add(key)
            log.warning("invalid stored setting, using its default", extra={"setting": key})
        return default, False
    _warned.discard(key)
    return value, True


async def current_trigger(svc: SettingsService) -> dict[str, Any] | None:
    """The job's `schedule`: GET /jobs and `enqueue_due` call it, so it never raises over a
    stored value; one out of range reads as its default (daily at 03:00)."""
    schedule, _ = await _valid(svc, SCHEDULE_KEY, validate_schedule, DEFAULT_SCHEDULE)
    time, _ = await _valid(svc, TIME_KEY, validate_time, DEFAULT_TIME)
    return trigger_for(schedule, time)


def backup_password(settings: Settings) -> bytes:
    """The password the restore tool will derive for this instance's key.

    Restore reads FINPANEL_MASTER_KEY's text from .env exactly as written, else the key
    finpanel generated, and never FINPANEL_MASTER_KEY_FILE. So a key only in that file, or a
    FINPANEL_MASTER_KEY written any way but its canonical base64 (stray spaces), is refused
    rather than used for backups restore couldn't open. Every refusal is fixed text with no
    exception chained to it: a decoding error can quote a character of the key.
    """
    raw = settings.master_key.get_secret_value() if settings.master_key is not None else ""
    if not raw and settings.master_key_file is not None:
        raise BackupError(KEY_ONLY_IN_FILE)
    try:
        key = master_key.resolve(settings, create=False)
    except ValueError:
        raise BackupError(KEY_NOT_CANONICAL if raw else KEY_UNREADABLE) from None
    if key.source == "env" and raw != key.encoded:
        raise BackupError(KEY_NOT_CANONICAL)
    try:
        return password_for(key.encoded)
    except UnicodeEncodeError:
        raise BackupError(KEY_NOT_CANONICAL) from None


async def _keep(ctx: JobContext) -> int | None:
    """`backup.keep`, or None when what is stored is out of range (then nothing is pruned)."""
    async with ctx.session_factory() as session:
        value = await SettingsService(session, ctx.data_keys).get(KEEP_KEY)
    try:
        validate_keep(value)
    except ValueError:
        return None
    return int(value)


def _prune(folder: Path, keep: int | None, result: dict[str, Any]) -> None:
    """Prunes beyond `keep` into `result["pruned"]`; a stored Keep out of range, or a prune
    that fails, leaves the run a success with a `warning`."""
    if keep is None:
        result["warning"] = (
            "The backup was written, but no old backups were removed: the stored Keep "
            "setting isn't a whole number from 1 to 365. Save Keep again to fix it."
        )
        return
    try:
        result["pruned"] = writer.prune(folder, keep)
    except OSError as exc:
        # The OS's reason only ("Permission denied"), never the exception's text.
        reason = exc.strerror or type(exc).__name__
        result["warning"] = f"The backup was written, but removing old backups failed: {reason}."
        log.warning("could not prune old backups", extra={"errno": exc.errno})


async def run_backup(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    """Dumps, encrypts and writes one automatic backup, then prunes beyond `backup.keep`.

    Pruning runs only after the backup is written, so a failing schedule never eats into the
    backups that worked; and a prune that fails leaves the run a success with a `warning`.
    """
    keep = await _keep(ctx)
    password = backup_password(ctx.settings)
    binary = ctx.settings.pg_dump
    if not os.path.isabs(binary):
        raise BackupError(PG_DUMP_NOT_ABSOLUTE)
    folder = ctx.settings.backups_path
    url = ctx.settings.database_url.get_secret_value()
    # The safety copy a restore takes first: kept until someone deletes it.
    manual = payload.get("reason") == "before_restore"
    async with aclosing(dump.pg_dump(url, binary)) as chunks:
        written = await writer.write_backup(
            folder, password, chunks, datetime.now(UTC), manual=manual
        )
    result: dict[str, Any] = {
        "file": written.name,
        "size": written.size,
        "keep": keep,
        "pruned": [],
    }
    # A manual copy adds no automatic backup, so it prunes nothing: nothing is deleted while
    # a restore waits on this run.
    if not manual:
        _prune(folder, keep, result)
    log.info(
        "backup written",
        extra={"file": written.name, "size": written.size, "pruned": len(result["pruned"])},
    )
    # A safety copy (the one a restore takes first) stays on this machine, whatever its
    # payload says about Drive; so does a run asked for with {"drive": false}.
    if not manual and payload.get("drive", True) is not False:
        try:
            report = await offsite.send(ctx, folder, written.name, datetime.now(UTC))
        except Exception:  # noqa: BLE001 - nothing on Drive fails a backup that was written
            log.exception("could not record the Google Drive upload", extra={"file": written.name})
            report = {"status": "failed", "file": written.name, "reason": "error"}
        if report["status"] != "skipped":
            result["drive"] = report
    return result


# "finpanel.modules.backup.errors.BackupError: The worker can't…" -> "The worker can't…"
_EXCEPTION_PREFIX = re.compile(r"^(?:[A-Za-z_][\w.]*\.)?[A-Z]\w*(?:Error|Exception): ")


def _text(value: Any) -> str | None:
    return value if isinstance(value, str) else None


def _run_out(
    status: str, finished_at: datetime | None, error: str | None, meta: dict[str, Any]
) -> BackupRunOut:
    size = meta.get("size")
    return BackupRunOut(
        status=status,
        finished_at=finished_at,
        error=None if error is None else _EXCEPTION_PREFIX.sub("", error),
        file=_text(meta.get("file")),
        size=size if isinstance(size, int) and not isinstance(size, bool) else None,
        warning=_text(meta.get("warning")),
    )


async def status(
    session: AsyncSession, svc: SettingsService, now: datetime, *, paused: bool = False
) -> BackupStatusOut:
    """What the Backups tab and the bell show, derived from the settings and the job's runs
    (the API never sees the backups folder).

    No alert while the schedule is off. Otherwise "failed" when the newest finished run
    failed, else "stale" when no backup succeeded within twice the interval, counted from the
    later of the last success and the moment the schedule was turned on: when
    `backup.schedule` was last saved, by a person or by the first worker start that found it
    unset (`store_schedule_default`). So a worker that started and never backed up alerts
    after two intervals. While nothing is stored, no worker has ever started: no alert then,
    so an upgrade or a fresh install isn't called stale before its worker has had a chance.
    """
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    now = now.astimezone(UTC)
    invalid: list[BackupSettingKey] = []
    schedule, ok = await _valid(svc, SCHEDULE_KEY, validate_schedule, DEFAULT_SCHEDULE)
    if not ok:
        invalid.append(SCHEDULE_KEY)
    time, ok = await _valid(svc, TIME_KEY, validate_time, DEFAULT_TIME)
    if not ok:
        invalid.append(TIME_KEY)
    keep = await svc.get(KEEP_KEY)
    try:
        validate_keep(keep)
    except ValueError:
        # The worker prunes nothing then (see `_keep`), so neither is 14 shown.
        keep = None
        invalid.append(KEEP_KEY)
    drive_keep = await svc.get(offsite.DRIVE_KEEP_KEY)
    try:
        offsite.validate_drive_keep(drive_keep)
    except ValueError:
        invalid.append(offsite.DRIVE_KEEP_KEY)
    trigger = trigger_for(schedule, time)
    last = await jobs_service.last_run(session, JOB_NAME)
    success = await jobs_service.last_success(session, JOB_NAME)
    active = await jobs_service.active_run(session, JOB_NAME)
    alert: Literal["failed", "stale"] | None = None
    if trigger is not None:
        if last is not None and last.status == "failed":
            alert = "failed"
        else:
            turned_on = await svc.stored_at(SCHEDULE_KEY)
            succeeded = None if success is None else success.finished_at
            marks = [t for t in (turned_on, succeeded) if t is not None]
            if marks and now - max(marks) > 2 * period(trigger):
                alert = "stale"
    return BackupStatusOut(
        schedule=schedule,
        time=time,
        keep=keep,
        next_run_at=None if trigger is None else next_slot(trigger, now),
        running=active is not None,
        last_run=None
        if last is None
        else _run_out(last.status, last.finished_at, last.error, last.metadata_),
        last_success=None
        if success is None
        else _run_out(success.status, success.finished_at, success.error, success.metadata_),
        alert=alert,
        invalid_settings=invalid,
        drive=await offsite.drive_status(session, svc),
        paused=paused,
        restored_at=await _notice_time(svc),
    )


async def restored_at(svc: SettingsService) -> datetime | None:
    """When a restore put a backup in place, while its notice stands; None for a value that
    isn't an aware ISO 8601 time."""
    value = await svc.get(RESTORED_KEY)
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return at if at is not None and at.tzinfo is not None else None


async def _notice_time(svc: SettingsService) -> datetime | None:
    """`restored_at`, while the Drive connection is still the restored one. A Connect made
    after the restore is the person's own grant, not the old machine's, so the notice ends."""
    at = await restored_at(svc)
    if at is None:
        return None
    connected = await gdrive_service.connected_at(svc)
    return None if connected is not None and connected > at else at


async def dismiss_restore_notice(svc: SettingsService, actor_user_id: uuid.UUID) -> None:
    await svc.unset(RESTORED_KEY, actor_user_id)


async def store_schedule_default(ctx: JobContext) -> bool:
    """Called once as the worker starts: stores the default schedule when none is stored, so
    `backup.schedule`'s time marks when the backups first had a worker to run them (the
    stale clock in `status` starts there). Never overwrites a stored value."""
    async with ctx.session_factory() as session:
        stored = await SettingsService(session, ctx.data_keys).store_default(
            SCHEDULE_KEY, source="worker"
        )
        await session.commit()
    if stored:
        log.info("default backup schedule stored", extra={"setting": SCHEDULE_KEY})
    return stored
