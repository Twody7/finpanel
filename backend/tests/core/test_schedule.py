from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone

import pytest

from finpanel.core import schedule

DAILY = {"trigger": "cron", "hour": 3, "minute": 0}
WEEKLY = {**DAILY, "day_of_week": "sun"}


def at(day: int, hour: int, minute: int = 0, month: int = 10, year: int = 2026) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=UTC)


def test_daily_slots_either_side_of_the_time() -> None:
    assert schedule.latest_slot(DAILY, at(13, 2, 59)) == at(12, 3)
    assert schedule.latest_slot(DAILY, at(13, 3, 0)) == at(13, 3)
    assert schedule.next_slot(DAILY, at(13, 3, 0)) == at(14, 3)
    assert schedule.next_slot(DAILY, at(13, 2, 59)) == at(13, 3)


def test_weekly_slots_fall_on_sunday() -> None:
    assert schedule.latest_slot(WEEKLY, at(13, 2, 59)) == at(11, 3)
    # Sunday before the time: the slot is the Sunday before.
    assert schedule.latest_slot(WEEKLY, at(11, 2, 0)) == at(4, 3)
    assert schedule.next_slot(WEEKLY, at(13, 2, 59)) == at(18, 3)


def test_slots_cross_the_year_end() -> None:
    assert schedule.latest_slot(DAILY, at(1, 0, 30, month=1, year=2027)) == at(
        31, 3, month=12, year=2026
    )
    # 2027-01-01 is a Friday: the Sunday before is 2026-12-27.
    assert schedule.latest_slot(WEEKLY, at(1, 0, 30, month=1, year=2027)) == at(
        27, 3, month=12, year=2026
    )


def test_minutes_count() -> None:
    trigger = {"trigger": "cron", "hour": 22, "minute": 15}
    assert schedule.latest_slot(trigger, at(13, 22, 14)) == at(12, 22, 15)
    assert schedule.latest_slot(trigger, at(13, 22, 15)) == at(13, 22, 15)


def test_now_in_another_zone_is_read_as_the_same_instant() -> None:
    lisbon_summer = timezone(timedelta(hours=1))
    # 03:30 at UTC+1 is 02:30 UTC: today's 03:00 UTC slot hasn't come yet.
    now = datetime(2026, 10, 13, 3, 30, tzinfo=lisbon_summer)
    assert schedule.latest_slot(DAILY, now) == at(12, 3)


def test_period() -> None:
    assert schedule.period(DAILY) == timedelta(days=1)
    assert schedule.period(WEEKLY) == timedelta(days=7)


def test_refuses_what_it_does_not_understand() -> None:
    with pytest.raises(ValueError):
        schedule.latest_slot({"trigger": "interval", "hours": 1}, at(13, 3))
    with pytest.raises(ValueError):
        schedule.latest_slot({**DAILY, "day_of_week": "funday"}, at(13, 3))
    with pytest.raises(ValueError):
        schedule.latest_slot(DAILY, datetime(2026, 10, 13, 3))  # naive


def test_a_one_off_slot_is_its_date_once_it_has_come() -> None:
    at = datetime(2026, 10, 19, 3, 10, tzinfo=UTC)
    trigger = {"trigger": "date", "run_date": at.isoformat()}
    assert schedule.latest_slot(trigger, at + timedelta(seconds=1)) == at
    assert schedule.latest_slot(trigger, at - timedelta(seconds=1)) == schedule.NEVER
    with pytest.raises(ValueError):
        schedule.latest_slot({"trigger": "date", "run_date": "2026-10-19T03:10:00"}, at)
