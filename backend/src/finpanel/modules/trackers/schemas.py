from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from finpanel.modules.categories.schemas import CategoryIn

Kind = Literal["in", "out", "both"]
FollowBy = Literal["time", "total"]


def _name(v: str) -> str:
    v = v.strip()
    if not 1 <= len(v) <= 40:
        raise ValueError("must be 1 to 40 characters")
    return v


class TrackerIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    kind: Kind
    follow_by: FollowBy = "time"

    @field_validator("name")
    @classmethod
    def _trim(cls, v: str) -> str:
        return _name(v)


class TrackerPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    kind: Kind | None = None
    follow_by: FollowBy | None = None
    # Set-aware: present (even null) writes it, absent leaves it.
    income_counted_in: uuid.UUID | None = None
    spending_counted_in: uuid.UUID | None = None

    @field_validator("name")
    @classmethod
    def _trim(cls, v: str | None) -> str | None:
        return None if v is None else _name(v)


class TrackerOut(BaseModel):
    id: uuid.UUID
    name: str
    kind: Kind
    follow_by: FollowBy
    income_counted_in: uuid.UUID | None
    spending_counted_in: uuid.UUID | None
    sort_order: int
    archived_at: datetime | None
    category_count: int
    account_ids: list[uuid.UUID]
    # One of its categories is pointed at by something, or its own accounts hold an entry
    # without a date in none of them: archive, not delete.
    in_use: bool
    # Its entries without a date (its categories' on any account, every one on its own).
    undated: int


class TrackerCategoryIn(CategoryIn):
    """A category added to a tracker: the tracker is the one in the path."""

    tracker_id: None = Field(default=None, exclude=True)


class OrderIn(BaseModel):
    ids: list[uuid.UUID]


class FigureSlot(BaseModel):
    # "YYYY-MM" in a monthly series, "YYYY" in a yearly one.
    slot: str
    money_in: Decimal
    money_out: Decimal


class CategoryFigure(BaseModel):
    # None: the own accounts' entries with no category ("No category").
    category_id: uuid.UUID | None
    # As the totals decide it: the category's kind, else the tracker's side (by sign for
    # "both").
    side: Literal["in", "out"]
    # In the base currency, signed as the side's total ("out" is what was spent, so a
    # refund lowers it); 0 when every counted entry is in another currency.
    amount: Decimal
    # Its booked counted entries left out for being in another currency.
    other_currency: int


class TrackerFiguresOut(BaseModel):
    kind: Kind
    follow_by: FollowBy
    period: str
    # Counts-in years of every dated entry the page lists, ascending.
    years: list[int]
    first_month: str | None
    granularity: Literal["month", "year"]
    # An "in" tracker fills earned, an "out" one spent, a "both" one money_in/money_out/result.
    earned: Decimal | None = None
    spent: Decimal | None = None
    money_in: Decimal | None = None
    money_out: Decimal | None = None
    result: Decimal | None = None
    series: list[FigureSlot]
    # Pending entries' sum (listed, never in the totals) and booked counted entries left out
    # for being in another currency, both within the period.
    pending_total: Decimal
    other_currency: int
    # Entries without a date the page lists (All time only: a year holds none). They count
    # in All time's totals and by_category, never in series, years or first_month.
    undated: int
    # The totals by category: side "in" then "out"; within a side, positive amounts largest
    # first, then zero and negative ones, then those only in other currencies, and the
    # "No category" line last.
    by_category: list[CategoryFigure]


class TrackerAccountIn(BaseModel):
    account_id: uuid.UUID


class AccountPreviewOut(BaseModel):
    # Entries on the account categorised outside the tracker (they would be cleared).
    to_clear: int


class BringInPreviewOut(BaseModel):
    entries: int
    rules: int


class BringInIn(BaseModel):
    category_id: uuid.UUID
    keep_counting: bool = True
