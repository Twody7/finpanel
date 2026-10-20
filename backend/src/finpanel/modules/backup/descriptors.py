"""What the backup module registers with core: its settings and its jobs."""

from __future__ import annotations

from finpanel.core.registry import (
    JobDescriptor,
    JobRegistry,
    SettingDescriptor,
    SettingsRegistry,
    job_registry,
    settings_registry,
)
from finpanel.modules.backup.offsite import (
    DEFAULT_DRIVE_KEEP,
    DRIVE_KEEP_KEY,
    PENDING_KEY,
    RETRY_JOB,
    retry_trigger,
    run_drive_retry,
    validate_drive_keep,
)
from finpanel.modules.backup.service import (
    DEFAULT_KEEP,
    DEFAULT_SCHEDULE,
    DEFAULT_TIME,
    JOB_NAME,
    KEEP_KEY,
    RESTORED_KEY,
    SCHEDULE_KEY,
    TIME_KEY,
    current_trigger,
    run_backup,
    validate_keep,
    validate_schedule,
    validate_time,
)

SETTINGS = (
    SettingDescriptor(
        SCHEDULE_KEY,
        "string",
        default=DEFAULT_SCHEDULE,
        label_key="settings.backup.schedule",
        group="backup",
        validator=validate_schedule,
    ),
    SettingDescriptor(
        TIME_KEY,
        "string",
        default=DEFAULT_TIME,
        label_key="settings.backup.time",
        group="backup",
        validator=validate_time,
    ),
    SettingDescriptor(
        KEEP_KEY,
        "integer",
        default=DEFAULT_KEEP,
        label_key="settings.backup.keep",
        group="backup",
        validator=validate_keep,
    ),
    SettingDescriptor(
        DRIVE_KEEP_KEY,
        "integer",
        default=DEFAULT_DRIVE_KEEP,
        label_key="settings.backup.drive_keep",
        group="backup",
        validator=validate_drive_keep,
    ),
    # The upload a retry is waiting to send ({file, failed_at, attempts}).
    SettingDescriptor(PENDING_KEY, "json", group="backup", internal=True),
    # When a restore put a backup in place: Admin → Backups warns about the old machine.
    SettingDescriptor(RESTORED_KEY, "string", group="backup", internal=True),
)


def register(reg: SettingsRegistry = settings_registry, jobs: JobRegistry = job_registry) -> None:
    """Idempotent: the API and the worker both call it."""
    for desc in SETTINGS:
        if not reg.has(desc.key):
            reg.register(desc)
    if not any(d.name == JOB_NAME for d in jobs.all()):
        jobs.register(
            JobDescriptor(
                JOB_NAME,
                run_backup,
                description=(
                    "Back up the database to the backups folder, and to Google Drive when "
                    "it's connected"
                ),
                schedule=current_trigger,
            )
        )
    if not any(d.name == RETRY_JOB for d in jobs.all()):
        jobs.register(
            JobDescriptor(
                RETRY_JOB,
                run_drive_retry,
                description="Try again to send a backup that didn't reach Google Drive",
                schedule=retry_trigger,
            )
        )
