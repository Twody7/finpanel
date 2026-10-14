"""What the backup module registers with core: its three settings and its job."""

from __future__ import annotations

from finpanel.core.registry import (
    JobDescriptor,
    JobRegistry,
    SettingDescriptor,
    SettingsRegistry,
    job_registry,
    settings_registry,
)
from finpanel.modules.backup.service import (
    DEFAULT_KEEP,
    DEFAULT_SCHEDULE,
    DEFAULT_TIME,
    JOB_NAME,
    KEEP_KEY,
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
                description="Back up the database to the backups folder",
                schedule=current_trigger,
            )
        )
