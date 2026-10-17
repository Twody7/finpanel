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


def test_split_rounds_the_total_down_once_then_splits_it() -> None:
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    shares = [(a, D("50")), (b, D("25")), (c, D("25"))]
    lines = compute.split(D("1553.69"), shares, "10")
    # 1553.69 rounds down to 1550 once; rounding each line on its own gave 770 / 380 / 380.
    assert [s.amount for s in lines] == [D("775.00"), D("387.50"), D("387.50")]
    assert [s.share for s in lines] == [D("50"), D("25"), D("25")]
    assert compute.remainder(D("1553.69"), "10") == D("3.69")


def test_split_lines_add_up_to_the_rounded_total_to_the_cent() -> None:
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    shares = [(a, D("33.33")), (b, D("33.33")), (c, D("33.34"))]
    lines = compute.split(D("100.00"), shares, "none")
    # 33.33 / 33.33 / 33.34 exactly: no cent to hand out.
    assert [s.amount for s in lines] == [D("33.33"), D("33.33"), D("33.34")]
    lines = compute.split(D("1001.00"), shares, "none")
    # 333.6333 / 333.6333 / 333.7334: floors 333.63 + 333.63 + 333.73 = 1000.99. The cent
    # goes to the largest remainder (0.34 of a cent, the third line).
    assert [s.amount for s in lines] == [D("333.63"), D("333.63"), D("333.74")]
    assert sum(s.amount for s in lines) == D("1001.00")


def test_leftover_cents_go_to_the_largest_remainder_then_the_first_in_share_order() -> None:
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    thirds = [(a, D("33.33")), (b, D("33.33")), (c, D("33.34"))]
    # 0.02 * 33.33% = 0.006666 (twice), 0.02 * 33.34% = 0.006668: every floor is 0; the two
    # cents go to the largest remainder (c) then to the first of the tied pair (a).
    lines = compute.split(D("0.02"), thirds, "none")
    assert [s.amount for s in lines] == [D("0.01"), D("0.00"), D("0.01")]
    halves = [(a, D("50")), (b, D("50"))]
    assert [s.amount for s in compute.split(D("0.01"), halves, "none")] == [D("0.01"), D("0")]
    # Stable: the same inputs give the same lines on every read.
    assert compute.split(D("0.02"), thirds, "none") == lines
    for total in ("1553.69", "999.99", "10.07", "0.05", "12345.67"):
        for step in compute.ROUNDING_STEPS:
            got = compute.split(D(total), thirds, step)
            assert sum(s.amount for s in got) == compute.round_down(D(total), step)
            assert all(s.amount >= 0 for s in got)


def test_shares_under_100_leave_the_unshared_part_in_everyday() -> None:
    a, b = uuid.uuid4(), uuid.uuid4()
    lines = compute.split(D("1553.69"), [(a, D("50")), (b, D("30"))], "10")
    # 80% of the rounded 1550; the other 20% (310) and the 3.69 rounding stay in everyday.
    assert [s.amount for s in lines] == [D("775.00"), D("465.00")]
    assert compute.remainder(D("1553.69"), "10") == D("3.69")
    lines = compute.split(D("100.01"), [(a, D("33.33"))], "none")
    assert [s.amount for s in lines] == [D("33.33")]


def test_split_without_a_step_keeps_whole_cents() -> None:
    a, b = uuid.uuid4(), uuid.uuid4()
    lines = compute.split(D("1000.0199"), [(a, D("50")), (b, D("50"))], "none")
    assert [s.amount for s in lines] == [D("500.01"), D("500.00")]
    # The 0.0099 under the cent is what stays, shown to the nearest cent.
    assert compute.remainder(D("1000.0199"), "none") == D("0.01")
    lines = compute.split(D("1000"), [(a, D("33.33")), (b, D("66.67"))], "10")
    assert [s.amount for s in lines] == [D("333.30"), D("666.70")]
    assert compute.remainder(D("1000"), "10") == D("0.00")


def test_a_total_below_one_step_is_zero_lines_and_all_of_it_stays() -> None:
    a = uuid.uuid4()
    assert [s.amount for s in compute.split(D("99.99"), [(a, D("100"))], "100")] == [D("0")]
    assert compute.remainder(D("99.99"), "100") == D("99.99")


def test_split_of_nothing_or_less_is_no_lines() -> None:
    a = uuid.uuid4()
    assert compute.split(D("0"), [(a, D("100"))], "none") == []
    assert compute.split(D("-5"), [(a, D("100"))], "none") == []
    assert compute.split(D("0"), [(a, D("100"))], "10") == []
    assert compute.remainder(D("0"), "10") == D("0")
    assert compute.remainder(D("-5"), "10") == D("0")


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
