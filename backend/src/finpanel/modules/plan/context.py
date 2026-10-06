"""What every plan read needs besides the month."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from finpanel.modules.plan.compute import RoundingStep


@dataclass(frozen=True)
class Ctx:
    """What every plan read needs besides the month, taken from the request."""

    today: date
    currency: str
    rounding: RoundingStep
