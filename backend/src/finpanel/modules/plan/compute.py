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
    # Estimates of the incomes not arrived yet, waiting or started anyway.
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
    """What's available is rounded down to the step once, then that total is split by the
    shares, one line per destination in whole cents. Nothing to split, no lines.

    Each line is the rounded total x share / 100, down to the cent. When the shares make 100%
    the lines add up to the rounded total exactly: the cents the floors left go one each to
    the largest remainders, ties to the first in share order, so every read gives the same
    lines. Under 100%, the unshared part stays in everyday with what rounding took.
    """
    if available <= 0:
        return []
    total = round_down(available, step)
    exact = [total * share / HUNDRED for _, share in shares]
    amounts = [max(ZERO, x.quantize(CENT, rounding=ROUND_DOWN)) for x in exact]
    if sum((s for _, s in shares), ZERO) == HUNDRED:
        leftover = int((total - sum(amounts, ZERO)) / CENT)
        by_remainder = sorted(range(len(shares)), key=lambda i: (amounts[i] - exact[i], i))
        for i in by_remainder[:leftover]:
            amounts[i] += CENT
    return [Split(a, s, amt) for (a, s), amt in zip(shares, amounts, strict=True)]


def remainder(available: Decimal, step: RoundingStep) -> Decimal:
    """What rounding the total down took from what's available: it stays in everyday."""
    if available <= 0:
        return ZERO
    return cents(available - round_down(available, step))
