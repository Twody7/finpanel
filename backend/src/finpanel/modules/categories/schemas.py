from __future__ import annotations

import re
import unicodedata
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

# One or more emoji code points, ZWJ sequences and variation selectors allowed; no ASCII letters.
_EMOJI_RE = re.compile(r"^(?:[\U0001F000-\U0001FAFF☀-➿⬀-⯿️‍\U0001F3FB-\U0001F3FF])+$")


def _check_emoji(v: str) -> str:
    if not _EMOJI_RE.match(v):
        raise ValueError("must be an emoji")
    return v


def _clean_unit(v: str | None) -> str | None:
    """A short free-text unit: trimmed, blank is none, at most 16 characters, no control ones."""
    if v is None:
        return None
    v = v.strip()
    if not v:
        return None
    if len(v) > 16 or any(unicodedata.category(ch).startswith("C") for ch in v):
        raise ValueError("must be a short unit like kWh")
    return v


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    emoji: str = Field(min_length=1, max_length=16)
    kind: Literal["expense", "income"] = "expense"
    is_utility: bool = False
    unit: str | None = None
    tracker_id: uuid.UUID | None = None

    @field_validator("emoji")
    @classmethod
    def _emoji(cls, v: str) -> str:
        return _check_emoji(v)

    @field_validator("unit")
    @classmethod
    def _unit(cls, v: str | None) -> str | None:
        return _clean_unit(v)


class CategoryPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    emoji: str | None = Field(default=None, min_length=1, max_length=16)
    kind: Literal["expense", "income"] | None = None
    is_utility: bool | None = None
    # Set-aware: present (even "" or null) writes it, absent leaves it.
    unit: str | None = None

    @field_validator("emoji")
    @classmethod
    def _emoji(cls, v: str | None) -> str | None:
        return None if v is None else _check_emoji(v)

    @field_validator("unit")
    @classmethod
    def _unit(cls, v: str | None) -> str | None:
        return _clean_unit(v)


class CategoryOut(BaseModel):
    id: uuid.UUID
    name: str
    emoji: str
    kind: str
    is_utility: bool
    unit: str | None
    sort_order: int
    archived_at: datetime | None
    tracker_id: uuid.UUID | None
    # Something (a transaction, a rule, an imported total) points at it: archive, not delete.
    in_use: bool = False


class OrderIn(BaseModel):
    ids: list[uuid.UUID]
