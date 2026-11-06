from __future__ import annotations

from datetime import date

import pytest

from finpanel.modules.expenses.schedule import due_months, is_due
from finpanel.modules.expenses.schemas import Schedule


def test_monthly_is_due_every_month() -> None:
    assert all(is_due(Schedule(), date(2026, m, 1)) for m in range(1, 13))


def test_quarterly_from_november_wraps_the_year() -> None:
    s = Schedule(frequency="quarterly", due_month=11)
    assert due_months(s) == [2, 5, 8, 11]
    assert [m for m in range(1, 13) if is_due(s, date(2027, m, 1))] == [2, 5, 8, 11]


def test_yearly_is_due_in_its_month_only() -> None:
    s = Schedule(frequency="yearly", due_month=3)
    assert due_months(s) == [3]
    assert is_due(s, date(2027, 3, 1)) and not is_due(s, date(2027, 4, 1))


def test_custom_is_due_in_the_months_ticked_only() -> None:
    s = Schedule(frequency="custom", months=[9, 1, 4, 9])
    assert s.months == [1, 4, 9]
    assert due_months(s) == [1, 4, 9]
    assert [m for m in range(1, 13) if is_due(s, date(2027, m, 1))] == [1, 4, 9]


@pytest.mark.parametrize(
    "kw",
    [
        {"frequency": "yearly"},
        {"frequency": "monthly", "due_month": 3},
        {"frequency": "custom"},
        {"frequency": "custom", "months": []},
        {"frequency": "custom", "due_month": 3, "months": [3]},
        {"frequency": "custom", "months": [0]},
        {"frequency": "custom", "months": [13]},
        {"frequency": "yearly", "due_month": 3, "months": [3]},
        {"frequency": "monthly", "months": [3]},
    ],
)
def test_a_schedule_names_its_months_exactly_as_its_frequency_needs(
    kw: dict[str, object],
) -> None:
    with pytest.raises(ValueError):
        Schedule(**kw)  # type: ignore[arg-type]


def test_an_empty_months_list_names_no_months() -> None:
    assert Schedule(frequency="monthly", months=[]).months is None
    assert Schedule(frequency="yearly", due_month=3, months=[]).months is None
