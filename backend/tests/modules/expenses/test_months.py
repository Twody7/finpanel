from datetime import date, datetime

import pytest

from finpanel.modules.expenses.months import month_of, month_year_of


@pytest.mark.parametrize(
    ("value", "month"),
    [
        (datetime(2026, 1, 1), 1),
        (date(2026, 2, 1), 2),
        ("2026-03", 3),
        ("04/2026", 4),
        ("5-2026", 5),
        ("Jun", 6),
        ("jul.", 7),
        ("Agosto", 8),
        ("set", 9),
        ("SETEMBRO", 9),
        ("out.", 10),
        ("November", 11),
        ("dez", 12),
        ("Março", 3),
        ("fev 2026", 2),
        ("jan-26", 1),
    ],
)
def test_recognised_month_headers(value: object, month: int) -> None:
    assert month_of(value) == month


@pytest.mark.parametrize("value", [None, "", "Total", "Food", "2026-13", 7, "13/2026"])
def test_not_months(value: object) -> None:
    assert month_of(value) is None


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (datetime(2025, 1, 31), (1, 2025)),
        ("2025-03", (3, 2025)),
        ("04/2026", (4, 2026)),
        ("Jan 2025", (1, 2025)),
        ("January 2026", (1, 2026)),
        ("jan-26", (1, 2026)),
        ("Jun", (6, None)),
    ],
)
def test_headers_report_their_year(value: object, expected: tuple[int, int | None]) -> None:
    assert month_year_of(value) == expected
