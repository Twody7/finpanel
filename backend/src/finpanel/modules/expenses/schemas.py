from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, model_validator

MONTH_PATTERN = r"^\d{4}-(0[1-9]|1[0-2])$"
RuleAction = Literal["categorise", "transfer", "exclude"]


def _check_options(action: str | None, category_ids: list[uuid.UUID] | None) -> None:
    if action is None or category_ids is None:
        return
    if len(set(category_ids)) != len(category_ids):
        raise ValueError("Each category can be offered once")
    if action == "categorise" and not category_ids:
        raise ValueError("Choose at least one category")
    if action != "categorise" and category_ids:
        raise ValueError("Only a categorise rule offers categories")


class RuleIn(BaseModel):
    pattern: str = Field(min_length=1, max_length=200)
    action: RuleAction
    category_ids: list[uuid.UUID] = Field(default_factory=list, max_length=9)
    is_recurring: bool = False
    enabled: bool = True
    apply: bool = True

    @model_validator(mode="after")
    def _options(self) -> RuleIn:
        _check_options(self.action, self.category_ids)
        return self


class RulePatch(BaseModel):
    pattern: str | None = Field(default=None, min_length=1, max_length=200)
    action: RuleAction | None = None
    category_ids: list[uuid.UUID] | None = Field(default=None, max_length=9)
    is_recurring: bool | None = None
    enabled: bool | None = None
    apply: bool = True


class RuleOut(BaseModel):
    id: uuid.UUID
    pattern: str
    action: RuleAction
    category_ids: list[uuid.UUID]
    is_recurring: bool
    enabled: bool
    paused: bool
    matched_this_year: int
    last_match: date | None
    created_at: datetime


class RuleSavedOut(BaseModel):
    rule: RuleOut
    applied: int


class RulePreviewIn(BaseModel):
    pattern: str = Field(min_length=1, max_length=200)
    month: str | None = Field(default=None, pattern=MONTH_PATTERN)
    exclude_rule_id: uuid.UUID | None = None


class PreviewRowOut(BaseModel):
    id: uuid.UUID
    effective_date: date
    description: str
    amount: Decimal
    currency: str
    classification: str | None
    category_id: uuid.UUID | None


class RuleOverlapOut(BaseModel):
    id: uuid.UUID
    pattern: str


class RulePreviewOut(BaseModel):
    pattern: str
    matches: int
    unsorted_in_month: int
    samples: list[PreviewRowOut]
    already_sorted: int
    already_sorted_samples: list[PreviewRowOut]
    overlaps: list[RuleOverlapOut]
