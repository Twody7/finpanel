from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

# Units and prices are stored as Numeric(28, 10), fees and cash as Numeric(18, 4).
Units = Annotated[Decimal, Field(max_digits=28, decimal_places=10, allow_inf_nan=False)]
UnitPrice = Annotated[Decimal, Field(gt=0, max_digits=28, decimal_places=10, allow_inf_nan=False)]
Fees = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=4, allow_inf_nan=False)]

# Children's own holdings arrive in phase 2; until then everything is the household's.
NO_CHILDREN_YET = "Holdings for a child aren't available yet"


class ChildUnitsIn(BaseModel):
    """Part of an entry's units set aside for one child (phase 2: refused until then)."""

    child_id: uuid.UUID
    units: Annotated[Units, Field(gt=0)]


class EntryIn(BaseModel):
    """A buy, a sale or a unit edit someone records by hand.

    `units` is what changes hands: above zero for a buy or a sale (the ledger stores a sale
    negative), signed and other than zero for an adjustment. `price` and `fees` are in the
    instrument's currency; an adjustment has neither, as it never moves cash.
    """

    type: Literal["buy", "sell", "adjust"]
    instrument_id: uuid.UUID
    account_id: uuid.UUID
    day: date
    units: Units
    price: UnitPrice | None = None
    fees: Fees | None = None
    owner_child_id: uuid.UUID | None = None
    children: list[ChildUnitsIn] = Field(default_factory=list)
    note: Annotated[str, Field(max_length=200)] | None = None

    @model_validator(mode="after")
    def _check(self) -> EntryIn:
        if self.type == "adjust":
            if self.units == 0:
                raise ValueError("Enter a number of units other than zero")
            if self.price is not None or self.fees is not None:
                raise ValueError("An adjustment has no price or fees")
        elif self.units <= 0:
            raise ValueError("Enter a number of units above zero")
        if self.owner_child_id is not None or self.children:
            raise ValueError(NO_CHILDREN_YET)
        return self


class DeletedEntry(BaseModel):
    """Everything needed to put a deleted entry back under its own id, cash move included."""

    id: uuid.UUID
    account_id: uuid.UUID
    instrument_id: uuid.UUID
    owner_child_id: uuid.UUID | None
    day: date
    type: Literal["buy", "sell", "adjust", "opening"]
    # Signed, as stored.
    units: Units
    price: Decimal | None
    fees: Decimal | None
    cash_amount: Decimal | None
    cash_currency: str | None
    source: Literal["manual", "import_xtb", "import_degiro"]
    external_id: str | None
    note: str | None

    @model_validator(mode="after")
    def _check(self) -> DeletedEntry:
        if self.units == 0:
            raise ValueError("An entry moves some units")
        if self.owner_child_id is not None:
            raise ValueError(NO_CHILDREN_YET)
        return self
