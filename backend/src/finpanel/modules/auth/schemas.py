from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from finpanel.modules.auth.passwords import PASSWORD_MAX_LENGTH, check_password_complexity


class LoginRequest(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")
    password: str = Field(min_length=1, max_length=1024)


class LoginResponse(BaseModel):
    status: Literal["ok", "totp_required"]


TourId = Literal[
    "welcome",
    "dashboard",
    "expenses",
    "plan",
    "investments",
    "networth",
    "utilities",
    "children",
    "trackers",
    "admin",
    "accounts",
]


class ToursOut(BaseModel):
    seen: list[TourId]
    off: bool


class ToursOffIn(BaseModel):
    off: bool


class UserOut(BaseModel):
    id: uuid.UUID
    username: str
    totp_enabled: bool
    must_change_password: bool
    setup_completed: bool
    tours: ToursOut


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


class TotpCode(BaseModel):
    code: str = Field(min_length=6, max_length=14)


class EnrolResponse(BaseModel):
    otpauth_uri: str


class RecoveryCodes(BaseModel):
    recovery_codes: list[str]


class EnrolRequest(BaseModel):
    # Setting 2FA up again needs the password; the first setup doesn't.
    password: str | None = Field(default=None, min_length=1, max_length=1024)


class ChangePassword(BaseModel):
    current_password: str = Field(min_length=1, max_length=1024)
    new_password: str = Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)

    @field_validator("new_password")
    @classmethod
    def _complexity(cls, v: str) -> str:
        return check_password_complexity(v)


class PersonOut(BaseModel):
    id: uuid.UUID
    username: str
    last_login_at: datetime | None
    you: bool
    # While the first sign-in (new password and 2FA) is unfinished: until when it's accepted.
    setup_until: datetime | None
    # Unfinished and past `setup_until`: only Reset sign-in lets them in again.
    expired: bool


class OwnPassword(BaseModel):
    """Adding, resetting and removing someone ask for the actor's own password again."""

    password: str = Field(min_length=1, max_length=1024)


class AddPerson(OwnPassword):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")


class PersonAdded(BaseModel):
    person: PersonOut
    # Shown once, here only: never stored, logged or audited in the clear.
    temporary_password: str
