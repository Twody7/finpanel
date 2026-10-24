"""What a position cost: average cost, in the instrument's currency or, given each priced buy's
cost already converted, in that currency (valuation passes base-currency costs, each converted
at its own day's rate, so the figure keeps the gain or loss on the exchange rate).

Units nobody knows the price of (an unpriced buy, an opening balance, coins moved in, or a buy
whose day had no rate to convert it) are kept apart as `unknown_units` instead of being given a
made-up cost; valuation says how much of the position the known cost covers.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from decimal import Decimal

from finpanel.modules.investments.models import LedgerEntry

ZERO = Decimal(0)
# Units are stored as Numeric(28, 10).
GRID = Decimal("1e-10")


@dataclass(frozen=True)
class CostBasis:
    known_units: Decimal
    # What the known units cost, fees included, in `currency`.
    known_cost: Decimal
    unknown_units: Decimal
    # The instrument's currency, or the currency of the `costs` given.
    currency: str


@dataclass(frozen=True)
class Costs:
    """What each priced buy cost, already converted into `currency`: by entry id, None for
    one that couldn't be."""

    currency: str
    of: Mapping[uuid.UUID, Decimal | None]


def _order(entry: LedgerEntry) -> tuple[object, ...]:
    # Entries recorded in one transaction share `created_at`; the UUID v7 id breaks the tie.
    return (entry.day, entry.created_at, entry.id)


def position_cost(
    entries: Iterable[LedgerEntry], currency: str, costs: Costs | None = None
) -> CostBasis:
    """Walk the entries by (day, created_at). `currency` is the instrument's: the prices paid
    are in it.

    A priced buy adds its units and `units x price + fees` to known; with `costs`, it adds
    `costs.of[entry.id]` instead (and the basis is in `costs.currency`), and a buy with no
    cost there (None or missing) counts as unknown. An unpriced buy, an opening or a positive
    adjustment adds to unknown. A negative adjustment takes from unknown first, then from
    known at average cost. A sale takes from known and unknown in proportion to their shares,
    the known part at average cost.

    Both buckets stay on the ledger's 10-place grid: a proportional share is rounded there and
    the other bucket takes the remainder, so known + unknown is always exactly the units held,
    and a position sold out leaves nothing behind.
    """
    known, cost, unknown = ZERO, ZERO, ZERO

    def take_known(units: Decimal) -> None:
        nonlocal known, cost
        units = min(units, known)
        if units <= 0:
            return
        if units == known:
            # All of it: exactly nothing left, never a rounding crumb.
            known, cost = ZERO, ZERO
            return
        cost -= cost * units / known
        known -= units

    for entry in sorted(entries, key=_order):
        units = entry.units
        paid: Decimal | None = None
        if entry.type == "buy" and entry.price is not None:
            if costs is None:
                paid = units * entry.price + (entry.fees or ZERO)
            else:
                paid = costs.of.get(entry.id)
        if paid is not None:
            known += units
            cost += paid
        elif units > 0:
            unknown += units
        elif entry.type == "sell":
            total = known + unknown
            if total <= 0:
                continue
            out = min(-units, total)
            if out == total:
                from_known = known
            else:
                share = (out * known / total).quantize(GRID)
                # Within what each bucket holds; the other one takes the remainder.
                from_known = min(max(share, out - unknown, ZERO), known, out)
            take_known(from_known)
            unknown -= out - from_known
        else:
            out = min(-units, known + unknown)
            from_unknown = min(out, unknown)
            unknown -= from_unknown
            take_known(out - from_unknown)
    return CostBasis(known, cost, unknown, currency if costs is None else costs.currency)
