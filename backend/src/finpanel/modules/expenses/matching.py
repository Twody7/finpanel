from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal


@dataclass(frozen=True)
class RuleSpec:
    """A rule as the matcher sees it: enabled, not paused, pattern already normalised."""

    id: uuid.UUID
    pattern: str
    action: str
    options: tuple[uuid.UUID, ...]
    created_at: datetime
    months_earlier: int = 0
    next_month_from_day: int | None = None
    # The exact signed amount (and its currency) an entry must have, or None for any amount.
    amount: Decimal | None = None
    amount_currency: str | None = None
    # What people call the rule; never used to match.
    label: str | None = None


def matches(pattern: str, text: str) -> bool:
    """Whole-word containment. Both sides are normalised, so single spaces separate words."""
    return bool(pattern) and f" {pattern} " in f" {text} "


def amount_fits(
    rule_amount: Decimal | None,
    rule_currency: str | None,
    amount: Decimal | None,
    currency: str | None,
) -> bool:
    """A rule without an amount fits any entry; one with an amount, only the same signed amount
    in the same currency (so a -9.99 charge never matches its +9.99 refund)."""
    if rule_amount is None:
        return True
    return amount is not None and amount == rule_amount and currency == rule_currency


def best_match(
    text: str,
    rules: Sequence[RuleSpec],
    *,
    amount: Decimal | None = None,
    currency: str | None = None,
) -> RuleSpec | None:
    """A matching rule with an amount first: it is more specific than any text alone. Then the
    longest pattern; ties go to the oldest rule, then the lowest id.

    Deterministic on purpose: the same entry must sort the same way on every sync.
    """
    if not text:
        return None
    hits = [
        r
        for r in rules
        if matches(r.pattern, text) and amount_fits(r.amount, r.amount_currency, amount, currency)
    ]
    if not hits:
        return None
    return min(hits, key=lambda r: (r.amount is None, -len(r.pattern), r.created_at, r.id.int))
