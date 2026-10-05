from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime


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


def matches(pattern: str, text: str) -> bool:
    """Whole-word containment. Both sides are normalised, so single spaces separate words."""
    return bool(pattern) and f" {pattern} " in f" {text} "


def best_match(text: str, rules: Sequence[RuleSpec]) -> RuleSpec | None:
    """The longest matching pattern; ties go to the oldest rule, then the lowest id.

    Deterministic on purpose: the same entry must sort the same way on every sync.
    """
    if not text:
        return None
    hits = [r for r in rules if matches(r.pattern, text)]
    if not hits:
        return None
    return min(hits, key=lambda r: (-len(r.pattern), r.created_at, r.id.int))
