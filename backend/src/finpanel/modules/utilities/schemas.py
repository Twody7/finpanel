from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel


class UtilityChangeOut(BaseModel):
    base: Decimal | None
    pct: int | None


class UtilityChangesOut(BaseModel):
    last_month: UtilityChangeOut
    last_year: UtilityChangeOut
    average: UtilityChangeOut
    average_months: int


class UtilityMonthOut(BaseModel):
    month: str  # "YYYY-MM"
    consumption: Decimal | None
    consumption_source: Literal["typed", "import"] | None
    paid: Decimal | None  # positive = paid
    paid_source: Literal["expenses_imported", "expenses_live", "sheet"] | None
    per_unit: Decimal | None
    consumption_changes: UtilityChangesOut | None
    per_unit_changes: UtilityChangesOut | None


class UtilityOut(BaseModel):
    category_id: uuid.UUID
    name: str
    emoji: str
    unit: str | None
    months: list[UtilityMonthOut]  # always 12, Jan..Dec
    total_consumption: Decimal | None
    average_consumption: Decimal | None
    total_paid: Decimal | None
    average_paid: Decimal | None
    average_per_unit: Decimal | None


class UtilitiesOut(BaseModel):
    currency: str
    year: int
    years: list[int]
    current_month: str
    utilities: list[UtilityOut]
