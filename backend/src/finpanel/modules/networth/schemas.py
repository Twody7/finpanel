from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from finpanel.core.decimals import exact
from finpanel.modules.networth.models import OWED_KINDS

Kind = Literal["property", "vehicle", "other_asset", "mortgage", "loan", "other_debt"]
Side = Literal["owned", "owed"]

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
# Numeric(18,4): at most 14 whole digits and 4 decimals.
Amount = Annotated[Decimal, Field(ge=0, max_digits=18, decimal_places=4), exact(4)]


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


class NetWorthChangeOut(BaseModel):
    """Today's figure minus the point of `base_day`, a month end: a plain difference. Not
    `ChangeOut`: investments' change figures have that name in the generated client."""

    base_day: date
    total: Decimal
    liquid: Decimal
    # The change in percent of each figure's own base; none when that base is zero or
    # negative, where a percentage misleads.
    total_pct: Decimal | None
    liquid_pct: Decimal | None


class LeftOutOut(BaseModel):
    """An account or item left out of the figures: its currency has no exchange rate."""

    name: str
    currency: str


class NetWorthOut(BaseModel):
    currency: str
    as_of: date
    total: Decimal
    liquid: Decimal
    cash: Decimal
    investments: Decimal
    owned: Decimal
    owned_liquid: Decimal
    owed: Decimal
    since_month_end: NetWorthChangeOut | None
    since_year_end: NetWorthChangeOut | None
    left_out: list[LeftOutOut]
    # Anything to show: an account's balance, a holding's value or an item.
    has_data: bool


class HistoryPointOut(BaseModel):
    day: date
    total: Decimal
    liquid: Decimal
    # A closed month end shows the cash and investments its close froze.
    closed: bool
