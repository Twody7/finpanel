"""The monthly plan's arithmetic: pure functions over Decimals, no database."""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_DOWN, Decimal
from typing import Literal

RoundingStep = Literal["none", "1", "10", "50", "100"]
ROUNDING_STEPS: tuple[RoundingStep, ...] = ("none", "1", "10", "50", "100")
ZERO = Decimal("0")
CENT = Decimal("0.01")
HUNDRED = Decimal("100")


def cents(x: Decimal) -> Decimal:
    return x.quantize(CENT)


def round_down(amount: Decimal, step: RoundingStep) -> Decimal:
    """Down to whole cents, then down to the step. What rounding removes stays in everyday."""
    exact = amount.quantize(CENT, rounding=ROUND_DOWN)
    if step == "none":
        return exact
    unit = Decimal(step)
    return cents((exact / unit).to_integral_value(rounding=ROUND_DOWN) * unit)


@dataclass(frozen=True)
class Figures:
    everyday_total: Decimal
    bills_to_come: Decimal
    one_offs_total: Decimal
    buffers_total: Decimal
    # Estimates of incomes not yet arrived, and only while the plan is waiting for them.
    incomes_expected: Decimal

    @property
    def available(self) -> Decimal:
        return (
            self.everyday_total
            - self.bills_to_come
            - self.one_offs_total
            - self.buffers_total
            + self.incomes_expected
        )

    @property
    def short(self) -> Decimal:
        return -self.available if self.available < 0 else ZERO


@dataclass(frozen=True)
class Split:
    account_id: uuid.UUID
    share: Decimal
    amount: Decimal


def split(
    available: Decimal, shares: Sequence[tuple[uuid.UUID, Decimal]], step: RoundingStep
) -> list[Split]:
    """One line per destination, each rounded down on its own. Nothing to split, no lines."""
    if available <= 0:
        return []
    return [Split(a, s, round_down(available * s / HUNDRED, step)) for a, s in shares]


def remainder(available: Decimal, splits: Sequence[Split]) -> Decimal:
    if available <= 0:
        return ZERO
    return cents(available - sum((s.amount for s in splits), ZERO))
