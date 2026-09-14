from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class BankOut(BaseModel):
    name: str
    country: str
    bic: str | None
    logo: str | None
    psu_types: list[str]
    beta: bool
    max_consent_days: int


class CallbackUrlOut(BaseModel):
    url: str


class AuthorizationIn(BaseModel):
    aspsp_name: str = Field(min_length=1, max_length=120)
    aspsp_country: str = Field(min_length=2, max_length=2)
    psu_type: Literal["personal", "business"] = "personal"


class AuthorizationStartOut(BaseModel):
    url: str


class ConnectionOut(BaseModel):
    id: uuid.UUID
    aspsp_name: str
    aspsp_country: str
    status: str
    valid_until: datetime | None
    authorized_at: datetime
    account_count: int
    last_error: str | None
