"""Automatic backups: the `backup.run` job, its settings, and how its schedule reads them.

Every backup this job writes is automatic, whether its slot or Run now queued it: it gets a
`finpanel-auto-…` name and counts towards `backup.keep`.
"""

from __future__ import annotations

import logging
import os
import re
from collections.abc import Callable
from contextlib import aclosing
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from finpanel.core import master_key
from finpanel.core.config import Settings
from finpanel.modules.backup import dump, writer
from finpanel.modules.backup.errors import (
    KEY_NOT_CANONICAL,
    KEY_ONLY_IN_FILE,
    KEY_UNREADABLE,
    PG_DUMP_NOT_ABSOLUTE,
    BackupError,
)
from finpanel.modules.backup.fileformat import password_for
from finpanel.modules.settings.service import SettingsService

if TYPE_CHECKING:
    from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.backup")

JOB_NAME = "backup.run"
SCHEDULE_KEY = "backup.schedule"
TIME_KEY = "backup.time"
KEEP_KEY = "backup.keep"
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


async def _valid(
    svc: SettingsService, key: str, validate: Callable[[Any], None], default: Any
) -> Any:
    """The stored value, or the default when what is stored no longer passes the validator
    (an older release's value, a hand edit): a warning in the log, never an exception."""
    value = await svc.get(key)
    try:
        validate(value)
    except ValueError:
        log.warning("invalid stored setting, using its default", extra={"setting": key})
        return default
    return value


async def current_trigger(svc: SettingsService) -> dict[str, Any] | None:
    """The job's `schedule`: GET /jobs and `enqueue_due` call it, so it never raises over a
    stored value; one out of range reads as its default (daily at 03:00)."""
    schedule = await _valid(svc, SCHEDULE_KEY, validate_schedule, DEFAULT_SCHEDULE)
    time = await _valid(svc, TIME_KEY, validate_time, DEFAULT_TIME)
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


async def run_backup(ctx: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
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
    async with aclosing(dump.pg_dump(url, binary)) as chunks:
        written = await writer.write_backup(folder, password, chunks, datetime.now(UTC))
    result: dict[str, Any] = {
        "file": written.name,
        "size": written.size,
        "keep": keep,
        "pruned": [],
    }
    if keep is None:
        result["warning"] = (
            "The backup was written, but no old backups were removed: the stored Keep "
            "setting isn't a whole number from 1 to 365. Save Keep again to fix it."
        )
    else:
        try:
            result["pruned"] = writer.prune(folder, keep)
        except OSError as exc:
            # The OS's reason only ("Permission denied"), never the exception's text.
            reason = exc.strerror or type(exc).__name__
            result["warning"] = (
                f"The backup was written, but removing old backups failed: {reason}."
            )
            log.warning("could not prune old backups", extra={"errno": exc.errno})
    log.info(
        "backup written",
        extra={"file": written.name, "size": written.size, "pruned": len(result["pruned"])},
    )
    return result
