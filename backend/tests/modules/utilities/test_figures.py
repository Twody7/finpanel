"""Price per unit and the comparisons. Pure; every figure is invented."""

from __future__ import annotations

from datetime import date
from decimal import Decimal

from finpanel.modules.utilities.figures import Change, changes, pct, per_unit

D = Decimal


def test_per_unit_four_places() -> None:
    assert per_unit(D("68.40"), D("312")) == D("0.2192")


def test_per_unit_needs_positive_paid_and_consumption() -> None:
    assert per_unit(D("-5"), D("10")) is None
    assert per_unit(D("10"), D("0")) is None
    assert per_unit(None, D("10")) is None
    assert per_unit(D("10"), None) is None


def test_pct() -> None:
    assert pct(D("312"), D("289")) == 8
    assert pct(D("1"), D("0")) is None
    assert pct(D("100"), D("100")) == 0
    assert pct(None, D("100")) is None
    assert pct(D("1"), D("2")) == -50
    assert pct(D("3"), D("2")) == 50  # half up


def _series(*pairs: tuple[date, str]) -> dict[date, Decimal]:
    return {m: D(v) for m, v in pairs}


def test_changes_none_without_a_value_for_the_month() -> None:
    assert changes({date(2026, 1, 1): D("1")}, date(2026, 2, 1)) is None


def test_changes_average_over_present_months() -> None:
    s = _series(
        (date(2026, 1, 1), "100"),
        (date(2026, 2, 1), "110"),
        (date(2026, 3, 1), "120"),
        (date(2026, 4, 1), "130"),
        (date(2026, 5, 1), "140"),
        (date(2026, 6, 1), "180"),
    )
    c = changes(s, date(2026, 6, 1))
    assert c is not None
    assert c.average_months == 5
    assert c.average == Change(D("120.0000"), 50)
    assert c.last_month == Change(D("140"), 29)
    assert c.last_year == Change(None, None)


def test_changes_missing_last_month_and_last_year_found() -> None:
    s = _series((date(2025, 6, 1), "200"), (date(2026, 6, 1), "250"))
    c = changes(s, date(2026, 6, 1))
    assert c is not None
    assert c.last_month == Change(None, None)
    assert c.last_year == Change(D("200"), 25)
    assert c.average_months == 1


def test_changes_window_crosses_the_year() -> None:
    s = _series((date(2025, 12, 1), "50"), (date(2026, 1, 1), "60"))
    c = changes(s, date(2026, 1, 1))
    assert c is not None
    assert c.last_month == Change(D("50"), 20)
