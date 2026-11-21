from __future__ import annotations

import uuid
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from finpanel.modules.expenses.schemas import ImportSheetOut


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


_LIMIT = Decimal(10) ** 14


class ReadingIn(BaseModel):
    """One month's consumption; null clears it."""

    consumption: Decimal | None

    @field_validator("consumption")
    @classmethod
    def _bounds(cls, v: Decimal | None) -> Decimal | None:
        if v is None:
            return v
        if not v.is_finite() or v < 0 or v >= _LIMIT:
            raise ValueError("consumption must be from 0 to below 1e14")
        if v != v.quantize(Decimal("0.0001")):
            raise ValueError("at most 4 decimals")
        return v


class UtilityImportPreviewOut(BaseModel):
    kind: Literal["xlsx", "csv"]
    delimiter: str | None
    decimal_separator: str
    sheets: list[ImportSheetOut]  # lines' suggested_category_id is always None
    # sheet name -> the utility whose name equals the sheet's, or None
    suggested: dict[str, uuid.UUID | None]


class UtilitySheetIn(BaseModel):
    sheet: str = Field(min_length=1, max_length=100)
    category_id: uuid.UUID
    consumption: dict[int, Decimal] = {}  # month 1..12 -> value
    paid: dict[int, Decimal] = {}


class UtilityImportIn(BaseModel):
    file_name: str = Field(min_length=1, max_length=255)
    year: int
    sheets: list[UtilitySheetIn] = Field(min_length=1, max_length=20)
    dry_run: bool = False


class UtilityImportChangeOut(BaseModel):
    category_id: uuid.UUID
    month: str  # "YYYY-MM"
    field: Literal["consumption", "paid"]
    old: Decimal | None
    new: Decimal
    replaces_typed: bool


class UtilityImportOut(BaseModel):
    year: int
    written: int  # values written (or, on a dry run, that would be)
    changes: list[UtilityImportChangeOut]  # values that differ from what is stored
