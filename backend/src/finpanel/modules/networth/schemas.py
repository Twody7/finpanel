from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from finpanel.modules.networth.models import OWED_KINDS

Kind = Literal["property", "vehicle", "other_asset", "mortgage", "loan", "other_debt"]
Side = Literal["owned", "owed"]

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
# Numeric(18,4): at most 14 whole digits and 4 decimals.
Amount = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=4)]


class ItemIn(BaseModel):
    name: Name
    kind: Kind
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    liquid: bool = False
    value: Amount
    since: date

    @model_validator(mode="after")
    def _no_liquid_debt(self) -> ItemIn:
        if self.liquid and self.kind in OWED_KINDS:
            raise ValueError("A debt can't be marked liquid")
        return self


class ItemPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    kind: Kind | None = None
    liquid: bool | None = None


class ItemOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: Kind
    side: Side
    currency: str
    liquid: bool
    value: Decimal
    value_day: date
    since: date


class ValueIn(BaseModel):
    day: date
    amount: Amount


class ValueOut(BaseModel):
    id: uuid.UUID
    day: date
    amount: Decimal
