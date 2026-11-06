"""When a recurring bill falls due."""

from __future__ import annotations

from datetime import date

from finpanel.modules.expenses.models import CategorisationRule
from finpanel.modules.expenses.schemas import Schedule

_STEP: dict[str, int] = {"monthly": 1, "quarterly": 3, "yearly": 12}


def due_months(s: Schedule) -> list[int]:
    """The calendar months (1-12) the bill falls due in, sorted."""
    if s.frequency == "custom":
        return list(s.months or [])
    if s.due_month is None:
        return list(range(1, 13))
    return sorted({(s.due_month - 1 + k) % 12 + 1 for k in range(0, 12, _STEP[s.frequency])})


def is_due(s: Schedule, month: date) -> bool:
    return month.month in due_months(s)


def of(rule: CategorisationRule) -> Schedule:
    return Schedule(frequency=rule.frequency, due_month=rule.due_month, months=rule.months)


def put(rule: CategorisationRule, s: Schedule) -> None:
    """Store `s` on the rule's schedule columns."""
    rule.frequency = s.frequency
    rule.due_month = s.due_month
    rule.months = s.months
