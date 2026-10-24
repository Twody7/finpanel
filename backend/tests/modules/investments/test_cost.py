"""Cost basis: average cost, with units whose price nobody knows kept apart."""

from __future__ import annotations

import random
import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

from finpanel.modules.investments.cost import CostBasis, Costs, position_cost
from finpanel.modules.investments.models import LedgerEntry

START = date(2026, 1, 5)
HOLDING = uuid.uuid4()


def _entries(*specs: tuple[str, str, str | None]) -> list[LedgerEntry]:
    """One entry per day, in the order given: (type, signed units, price or None)."""
    out = []
    for i, (kind, units, price) in enumerate(specs):
        out.append(
            LedgerEntry(
                id=uuid.uuid4(),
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
    assert position_cost(entries, "EUR") == CostBasis(Decimal(15), Decimal(225), Decimal(0), "EUR")


def test_given_costs_replace_price_times_units_and_a_missing_one_is_unknown() -> None:
    # Costs already converted (say, to euros at each buy's own day rate).
    first, second, sale = _entries(("buy", "10", "10"), ("buy", "10", "20"), ("sell", "-5", "30"))
    costs = Costs("EUR", {first.id: Decimal("90"), second.id: None})
    basis = position_cost([first, second, sale], "USD", costs)
    # 20 units, half of known cost: the sale takes 2.5 known (average 9) and 2.5 unknown.
    assert basis == CostBasis(Decimal("7.5"), Decimal("67.5"), Decimal("7.5"), "EUR")


def test_unpriced_units_are_tracked_apart_and_sold_in_proportion() -> None:
    entries = _entries(("buy", "10", "10"), ("buy", "10", None), ("sell", "-10", "12"))
    assert position_cost(entries, "EUR") == CostBasis(Decimal(5), Decimal(50), Decimal(5), "EUR")


def test_moving_coins_out_takes_unknown_first() -> None:
    entries = _entries(("buy", "10", "10"), ("adjust", "5", None), ("adjust", "-7", None))
    # The 5 of unknown origin go first, then 2 of the known at their average 10.
    assert position_cost(entries, "EUR") == CostBasis(Decimal(8), Decimal(80), Decimal(0), "EUR")


def test_an_opening_balance_has_no_known_cost() -> None:
    entries = _entries(("opening", "3", None), ("buy", "1", "40"))
    assert position_cost(entries, "EUR") == CostBasis(Decimal(1), Decimal(40), Decimal(3), "EUR")


def test_fees_add_to_what_a_buy_cost() -> None:
    (entry,) = _entries(("buy", "2", "131.80"))
    entry.fees = Decimal("1.00")
    assert position_cost([entry], "EUR") == CostBasis(
        Decimal(2), Decimal("264.60"), Decimal(0), "EUR"
    )


def test_entries_are_walked_by_day_whatever_order_they_come_in() -> None:
    entries = _entries(("buy", "10", "10"), ("buy", "10", None), ("sell", "-10", "12"))
    assert position_cost(list(reversed(entries)), "EUR") == position_cost(entries, "EUR")


def test_selling_everything_leaves_nothing_behind() -> None:
    entries = _entries(("buy", "3", "10"), ("buy", "4", "7"), ("sell", "-7", "9"))
    assert position_cost(entries, "EUR") == CostBasis(Decimal(0), Decimal(0), Decimal(0), "EUR")


def test_a_proportional_sale_leaves_no_crumbs_once_everything_is_gone() -> None:
    entries = _entries(
        ("buy", "7262.83", "0.98"),
        ("buy", "0.0244547", "4.61"),
        ("adjust", "176.788", None),
        ("buy", "0.029742", "5.61"),
        ("sell", "-0.0222201", "5"),
        ("adjust", "62245.5", None),
        ("adjust", "-69685.1499766", None),
    )
    assert sum(e.units for e in entries) == 0
    assert position_cost(entries, "EUR") == CostBasis(Decimal(0), Decimal(0), Decimal(0), "EUR")


GRID = Decimal("1e-10")


def _grid_units(rng: random.Random, most: Decimal) -> Decimal:
    """A number of units on the ledger's 10-place grid, above zero and at most `most`."""
    if rng.random() < 0.2:
        return most
    return max(GRID, Decimal(rng.randint(1, int(most / GRID))) * GRID)


def test_known_and_unknown_always_add_up_to_what_is_held() -> None:
    # Seeded, so a failure replays; not a security use.
    rng = random.Random(20261023)  # noqa: S311
    for _ in range(400):
        specs: list[tuple[str, str, str | None]] = []
        held = Decimal(0)
        for _ in range(rng.randint(1, 12)):
            roll = rng.random()
            if held > 0 and roll < 0.3:
                out = _grid_units(rng, held)
                specs.append(("sell", str(-out), "1"))
                held -= out
            elif held > 0 and roll < 0.45:
                out = _grid_units(rng, held)
                specs.append(("adjust", str(-out), None))
                held -= out
            else:
                units = Decimal(rng.randint(1, 10**9)) / Decimal(10) ** rng.randint(0, 7)
                kind = rng.choice(["priced", "unpriced", "adjust", "opening"])
                if kind == "priced":
                    price = Decimal(rng.randint(1, 10**8)) / Decimal(10) ** rng.randint(0, 9)
                    specs.append(("buy", str(units), str(price)))
                else:
                    specs.append(("buy" if kind == "unpriced" else kind, str(units), None))
                held += units
            basis = position_cost(_entries(*specs), "EUR")
            assert basis.known_units + basis.unknown_units == held, specs
            assert basis.known_units >= 0 and basis.unknown_units >= 0, specs
            assert basis.known_units == basis.known_units.quantize(GRID), specs
            assert basis.unknown_units == basis.unknown_units.quantize(GRID), specs
            assert basis.known_cost >= 0, specs
            if basis.known_units == 0:
                assert basis.known_cost == 0, specs


def test_the_basis_says_which_currency_it_is_in() -> None:
    # Prices paid are in the listing's currency; given costs, in theirs (the base currency).
    first, second = _entries(("buy", "2", "10"), ("buy", "1", "13"))
    assert position_cost([first, second], "USD").currency == "USD"
    given = Costs("EUR", {first.id: Decimal("16"), second.id: Decimal("10.40")})
    assert position_cost([first, second], "USD", given) == CostBasis(
        Decimal(3), Decimal("26.40"), Decimal(0), "EUR"
    )
