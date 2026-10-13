"""Where a settings-driven job's slots fall (see `JobDescriptor.schedule`).

Only the shape those schedules use is understood: `{"trigger": "cron", "hour": H,
"minute": M}`, optionally with `"day_of_week": "mon".."sun"` for a weekly one. Times are UTC,
like the scheduler's.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

WEEKDAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")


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
    hour, minute, weekday = _parse(trigger)
    now = now.astimezone(UTC)
    slot = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if weekday is not None:
        slot -= timedelta(days=(slot.weekday() - weekday) % 7)
    return slot if slot <= now else slot - period(trigger)


def next_slot(trigger: dict[str, Any], now: datetime) -> datetime:
    """The first slot after `now`."""
    return latest_slot(trigger, now) + period(trigger)
