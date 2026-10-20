from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel

BackupSettingKey = Literal["backup.schedule", "backup.time", "backup.keep", "backup.drive_keep"]
DriveProblem = Literal[
    "not_configured",
    "client_rejected",
    "revoked",
    "folder_missing",
    "quota_full",
    "api_disabled",
    "unreachable",
    "error",
    "gave_up",
]


class BackupRunOut(BaseModel):
    status: str
    finished_at: datetime | None
    # Readable: the exception's class name is taken off ("The worker can't write…").
    error: str | None
    file: str | None
    size: int | None
    # A run that succeeded but left something to fix (old backups not pruned).
    warning: str | None


class BackupDriveOut(BaseModel):
    connected: bool
    folder_name: str | None
    folder_url: str | None
    # None while the stored value is out of range: nothing is deleted from Drive then.
    keep: int | None
    # The newest backup that reached Drive, and when.
    last_file: str | None
    last_uploaded_at: datetime | None
    # Complete backups (with their .hmac) on Drive after that upload's retention.
    count: int | None
    # The newest Drive outcome's problem, if it had one.
    error: DriveProblem | None
    # When the run that reported `error` finished, and what failed: the upload, or only the
    # deleting of old backups after it arrived ("cleanup", never retried on its own). Both
    # None when `error` is.
    error_at: datetime | None
    error_during: Literal["upload", "cleanup"] | None
    # When finpanel tries the failed upload again.
    retry_at: datetime | None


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
    drive: BackupDriveOut
    # The worker is parked: a restore replaced the data under a key FINPANEL_MASTER_KEY(_FILE)
    # doesn't hold yet. No backup or bank sync runs until finpanel restarts with that key.
    paused: bool
    # When a restore put a backup in place, until someone dismisses the notice about the old
    # machine (DELETE /backup/restore-notice).
    restored_at: datetime | None


class RestoreOut(BaseModel):
    # restarting: the api is about to exit, and Docker starts it on the restored data.
    # restart_required: the key comes from FINPANEL_MASTER_KEY(_FILE) and differs: set it, restart.
    state: Literal["restarting", "restart_required"]
    key_source: Literal["env", "file", "generated"]
    # This api process. GET /ready answers another once the restart is done.
    boot_id: str
