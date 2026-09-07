from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, EmailStr, Field


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=1024)


class LoginResponse(BaseModel):
    status: Literal["ok", "totp_required"]


class UserOut(BaseModel):
    id: uuid.UUID
    email: str
    totp_enabled: bool
    setup_completed: bool


class SessionInfo(BaseModel):
    user: UserOut
    csrf_token: str


class SessionOut(BaseModel):
    id: uuid.UUID
    created_at: datetime
    last_seen_at: datetime
    user_agent: str | None
    ip: str | None
    current: bool
