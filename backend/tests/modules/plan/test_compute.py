from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import pytest

from finpanel.modules.plan import compute, months

D = Decimal


@pytest.mark.parametrize(
    ("step", "expected"),
    [
        ("none", "1823.47"),
        ("1", "1823.00"),
        ("10", "1820.00"),
        ("50", "1800.00"),
        ("100", "1800.00"),
    ],
)
def test_round_down_to_each_step(step: compute.RoundingStep, expected: str) -> None:
    assert compute.round_down(D("1823.4799"), step) == D(expected)


def test_round_down_below_one_step_is_zero() -> None:
    assert compute.round_down(D("99.99"), "100") == D("0.00")


def test_available_and_short() -> None:
    f = compute.Figures(D("3000"), D("900"), D("150"), D("100"), D("0"))
    assert f.available == D("1850") and f.short == D("0")
    f = compute.Figures(D("500"), D("900"), D("0"), D("100"), D("200"))
    assert f.available == D("-300") and f.short == D("300")


def test_split_rounds_each_line_down_and_keeps_the_remainder() -> None:
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    lines = compute.split(D("1000.01"), [(a, D("50")), (b, D("25")), (c, D("25"))], "none")
    assert [s.amount for s in lines] == [D("500.00"), D("250.00"), D("250.00")]
    assert compute.remainder(D("1000.01"), lines) == D("0.01")
    lines = compute.split(D("1000"), [(a, D("33.33")), (b, D("66.67"))], "10")
    assert [s.amount for s in lines] == [D("330.00"), D("660.00")]
    assert compute.remainder(D("1000"), lines) == D("10.00")


def test_split_of_nothing_or_less_is_no_lines() -> None:
    a = uuid.uuid4()
    assert compute.split(D("0"), [(a, D("100"))], "none") == []
    assert compute.split(D("-5"), [(a, D("100"))], "none") == []


def test_a_zero_share_gets_a_zero_line() -> None:
    a, b = uuid.uuid4(), uuid.uuid4()
    lines = compute.split(D("100"), [(a, D("100")), (b, D("0"))], "1")
    assert [s.amount for s in lines] == [D("100.00"), D("0.00")]


def test_months_cross_years() -> None:
    assert months.add(date(2026, 12, 1), 1) == date(2027, 1, 1)
    assert months.add(date(2026, 1, 1), -1) == date(2025, 12, 1)
    assert months.last_day(date(2028, 2, 1)) == date(2028, 2, 29)
    assert months.first("2026-10") == date(2026, 10, 1)
    assert months.text(date(2026, 10, 1)) == "2026-10"
    assert months.of(date(2026, 10, 17)) == date(2026, 10, 1)
