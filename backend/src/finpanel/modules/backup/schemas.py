from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

BackupSettingKey = Literal["backup.schedule", "backup.time", "backup.keep"]


class BackupRunOut(BaseModel):
    status: str
    finished_at: datetime | None
    # Readable: the exception's class name is taken off ("The worker can't write…").
    error: str | None
    file: str | None
    size: int | None
    # A run that succeeded but left something to fix (old backups not pruned).
    warning: str | None


class BackupStatusOut(BaseModel):
    # What the worker uses: a stored value it can't use reads as its default, and is listed
    # in `invalid_settings`.
    schedule: Literal["off", "daily", "weekly"]
    # HH:MM, UTC.
    time: str
    # None while the stored Keep is out of range: the worker then prunes nothing.
    keep: int | None
    next_run_at: datetime | None
    # A run is queued or running.
    running: bool
    # The newest finished run, whatever its outcome.
    last_run: BackupRunOut | None
    last_success: BackupRunOut | None
    alert: Literal["failed", "stale"] | None
    # Stored settings that fail their validator (an older release's value, a hand edit).
    # Saving them again fixes them.
    invalid_settings: list[BackupSettingKey]
