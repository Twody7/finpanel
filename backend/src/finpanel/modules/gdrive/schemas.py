from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from finpanel.modules.gdrive.errors import FOLDER_NAME

DEFAULT_FOLDER = "finpanel backups"
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def _folder_name(value: str) -> str:
    value = value.strip()
    if not value or len(value) > 100 or _CONTROL.search(value):
        raise ValueError(FOLDER_NAME)
    return value


class GdriveStatusOut(BaseModel):
    # A client ID and secret are saved.
    configured: bool
    # finpanel holds a grant and a folder (the grant may still turn out revoked: the probe and
    # the Backups tab say so).
    connected: bool
    email: str | None
    folder_name: str | None
    folder_url: str | None
    # When the current connection was made (its grant or folder last written); None while
    # not connected.
    connected_at: datetime | None


class ConnectIn(BaseModel):
    folder_name: str = Field(default=DEFAULT_FOLDER, max_length=200)

    @field_validator("folder_name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _folder_name(v)


class ConnectOut(BaseModel):
    user_code: str
    verification_url: str
    # Seconds from now, never a time of day: the browser's clock needn't agree with anyone's.
    expires_in: int
    interval: int


class PollOut(BaseModel):
    state: Literal["pending", "connected", "denied", "expired"]
    # Seconds to wait before the next poll (grows when Google says slow_down).
    interval: int
    status: GdriveStatusOut
