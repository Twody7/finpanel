"""Where a settings-driven job's slots fall (see `JobDescriptor.schedule`).

Only the shapes those schedules use are understood: `{"trigger": "cron", "hour": H,
"minute": M}`, optionally with `"day_of_week": "mon".."sun"` for a weekly one, and
`{"trigger": "date", "run_date": "<ISO 8601 with offset>"}`, a one-off (the Drive upload
retry). Times are UTC, like the scheduler's.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
# The latest slot of a one-off date still to come: before every run, so nothing is due yet.
NEVER = datetime.min.replace(tzinfo=UTC)


def _one_off(trigger: dict[str, Any]) -> datetime | None:
    if trigger.get("trigger") != "date":
        return None
    run = datetime.fromisoformat(str(trigger["run_date"]))
    if run.tzinfo is None:
        raise ValueError(f"unsupported schedule: {trigger!r}")
    return run.astimezone(UTC)


def _parse(trigger: dict[str, Any]) -> tuple[int, int, int | None]:
    if trigger.get("trigger") != "cron" or "hour" not in trigger:
        raise ValueError(f"unsupported schedule: {trigger!r}")
    day = trigger.get("day_of_week")
    if day is not None and day not in WEEKDAYS:
        raise ValueError(f"unsupported schedule: {trigger!r}")
    weekday = None if day is None else WEEKDAYS.index(day)
    return int(trigger["hour"]), int(trigger.get("minute", 0)), weekday


def period(trigger: dict[str, Any]) -> timedelta:
    """How far apart the slots are: a day, or a week when a weekday is set."""
    return timedelta(days=1 if _parse(trigger)[2] is None else 7)


def latest_slot(trigger: dict[str, Any], now: datetime) -> datetime:
    """The last slot at or before `now`, which must be timezone-aware."""
    if now.tzinfo is None:
        raise ValueError("now must be timezone-aware")
    one_off = _one_off(trigger)
    if one_off is not None:
        return one_off if one_off <= now.astimezone(UTC) else NEVER
    hour, minute, weekday = _parse(trigger)
    now = now.astimezone(UTC)
    slot = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if weekday is not None:
        slot -= timedelta(days=(slot.weekday() - weekday) % 7)
    return slot if slot <= now else slot - period(trigger)


def next_slot(trigger: dict[str, Any], now: datetime) -> datetime:
    """The first slot after `now`."""
    return latest_slot(trigger, now) + period(trigger)
