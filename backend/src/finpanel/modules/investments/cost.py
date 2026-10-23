"""What a position cost: average cost, in the instrument's currency.

Units nobody knows the price of (an unpriced buy, an opening balance, coins moved in) are kept
apart as `unknown_units` instead of being given a made-up cost; valuation converts the known
cost to the base currency and says how much of the position it covers.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal

from finpanel.modules.investments.models import LedgerEntry

ZERO = Decimal(0)


@dataclass(frozen=True)
class CostBasis:
    known_units: Decimal
    # What the known units cost, fees included, in the instrument's currency.
    known_cost_ccy: Decimal
    unknown_units: Decimal


def _order(entry: LedgerEntry) -> tuple[object, ...]:
    # Entries recorded in one transaction share `created_at`; the UUID v7 id breaks the tie.
    return (entry.day, entry.created_at, entry.id)


def position_cost(entries: Iterable[LedgerEntry]) -> CostBasis:
    """Walk the entries by (day, created_at).

    A priced buy adds its units and `units x price + fees` to known. An unpriced buy, an opening
    or a positive adjustment adds to unknown. A negative adjustment takes from unknown first,
    then from known at average cost. A sale takes from known and unknown in proportion to their
    shares, the known part at average cost.
    """
    known, cost, unknown = ZERO, ZERO, ZERO

    def take_known(units: Decimal) -> None:
        nonlocal known, cost
        units = min(units, known)
        if units <= 0:
            return
        # All of it: exactly nothing left, never a rounding crumb.
        cost = ZERO if units == known else cost - cost * units / known
        known -= units

    for entry in sorted(entries, key=_order):
        units = entry.units
        if entry.type == "buy" and entry.price is not None:
            known += units
            cost += units * entry.price + (entry.fees or ZERO)
        elif units > 0:
            unknown += units
        elif entry.type == "sell":
            total = known + unknown
            if total <= 0:
                continue
            out = min(-units, total)
            from_known = known if out == total else out * known / total
            from_unknown = out - from_known
            take_known(from_known)
            unknown = max(unknown - from_unknown, ZERO)
        else:
            out = -units
            from_unknown = min(out, unknown)
            unknown -= from_unknown
            take_known(out - from_unknown)
    return CostBasis(known, cost, unknown)
