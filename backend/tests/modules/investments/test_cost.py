"""Cost basis: average cost, with units whose price nobody knows kept apart."""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from finpanel.modules.investments.cost import CostBasis, position_cost
from finpanel.modules.investments.models import LedgerEntry

START = date(2026, 1, 5)
HOLDING = uuid.uuid4()


def _entries(*specs: tuple[str, str, str | None]) -> list[LedgerEntry]:
    """One entry per day, in the order given: (type, signed units, price or None)."""
    out = []
    for i, (kind, units, price) in enumerate(specs):
        out.append(
            LedgerEntry(
                holding_id=HOLDING,
                day=START + timedelta(days=i),
                type=kind,
                units=Decimal(units),
                price=Decimal(price) if price is not None else None,
                source="manual",
                created_at=datetime(2026, 1, 5, tzinfo=UTC) + timedelta(minutes=i),
            )
        )
    return out


def test_average_cost_survives_a_partial_sale() -> None:
    entries = _entries(("buy", "10", "10"), ("buy", "10", "20"), ("sell", "-5", "30"))
    assert position_cost(entries) == CostBasis(Decimal(15), Decimal(225), Decimal(0))


def test_unpriced_units_are_tracked_apart_and_sold_in_proportion() -> None:
    entries = _entries(("buy", "10", "10"), ("buy", "10", None), ("sell", "-10", "12"))
    assert position_cost(entries) == CostBasis(Decimal(5), Decimal(50), Decimal(5))


def test_moving_coins_out_takes_unknown_first() -> None:
    entries = _entries(("buy", "10", "10"), ("adjust", "5", None), ("adjust", "-7", None))
    # The 5 of unknown origin go first, then 2 of the known at their average 10.
    assert position_cost(entries) == CostBasis(Decimal(8), Decimal(80), Decimal(0))


def test_an_opening_balance_has_no_known_cost() -> None:
    entries = _entries(("opening", "3", None), ("buy", "1", "40"))
    assert position_cost(entries) == CostBasis(Decimal(1), Decimal(40), Decimal(3))


def test_fees_add_to_what_a_buy_cost() -> None:
    (entry,) = _entries(("buy", "2", "131.80"))
    entry.fees = Decimal("1.00")
    assert position_cost([entry]) == CostBasis(Decimal(2), Decimal("264.60"), Decimal(0))


def test_entries_are_walked_by_day_whatever_order_they_come_in() -> None:
    entries = _entries(("buy", "10", "10"), ("buy", "10", None), ("sell", "-10", "12"))
    assert position_cost(list(reversed(entries))) == position_cost(entries)


def test_selling_everything_leaves_nothing_behind() -> None:
    entries = _entries(("buy", "3", "10"), ("buy", "4", "7"), ("sell", "-7", "9"))
    assert position_cost(entries) == CostBasis(Decimal(0), Decimal(0), Decimal(0))
