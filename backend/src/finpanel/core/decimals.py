"""A Decimal a request carries, held to what a Numeric column stores.

pydantic 2.13's `max_digits` and `decimal_places` let an exponent past about -10^8 through
(`1e-99999999` normalises to zero when it counts the places), and a zero keeps whatever
exponent it was written with (`0E-99999999`). asyncpg can send neither, so such a request
ended in a 500. `exact(places)` goes after pydantic's own checks on every money and units
input: a finite number with at most `places` decimal places, and a zero is plain 0.
"""

from __future__ import annotations

from collections.abc import Callable
from decimal import Decimal, InvalidOperation

from pydantic import AfterValidator


def _check(places: int) -> Callable[[Decimal], Decimal]:
    step = Decimal(1).scaleb(-places)

    def check(value: Decimal) -> Decimal:
        if not value.is_finite():
            raise ValueError("Enter a number")
        if value.is_zero():
            return Decimal(0)
        try:
            fits = value.quantize(step) == value
        except InvalidOperation:
            fits = False
        if not fits:
            raise ValueError(f"at most {places} decimals")
        # Trailing zeros past the places go (1.2300000 is 1.2300); never an exponent form.
        return value.quantize(step) if int(value.as_tuple().exponent) < -places else value

    return check


def exact(places: int) -> AfterValidator:
    """The validator for a Decimal with at most `places` decimal places (see the module)."""
    return AfterValidator(_check(places))
