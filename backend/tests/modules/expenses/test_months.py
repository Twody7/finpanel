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


@pytest.mark.parametrize(
    ("header", "month"),
    [
        ("Enero", 1),
        ("ene", 1),
        ("gennaio", 1),
        ("Januar", 1),
        ("janvier", 1),
        ("januari", 1),
        ("févr.", 2),
        ("Februar", 2),
        ("März", 3),
        ("maart", 3),
        ("avril", 4),
        ("Mai", 5),
        ("maggio", 5),
        ("mei", 5),
        ("juin", 6),
        ("giugno", 6),
        ("juillet", 7),
        ("luglio", 7),
        ("août", 8),
        ("agosto", 8),
        ("septiembre", 9),
        ("settembre", 9),
        ("Oktober", 10),
        ("ottobre", 10),
        ("noviembre", 11),
        ("diciembre", 12),
        ("Dezember", 12),
        ("décembre", 12),
    ],
)
def test_month_names_in_the_common_european_languages(header: str, month: int) -> None:
    assert month_of(header) == month


def test_every_name_means_one_month_only() -> None:
    from finpanel.modules.expenses.months import _NAMES

    seen: dict[str, int] = {}
    for month, names in _NAMES.items():
        for name in names:
            assert seen.setdefault(name, month) == month, name
