from __future__ import annotations

from typing import Any

from pydantic import BaseModel


class SettingViewOut(BaseModel):
    key: str
    type: str
    is_secret: bool
    group: str
    label_key: str
    is_set: bool
    hint: str | None
    value: Any | None
    choices: list[str] | None = None


class SettingValueIn(BaseModel):
    value: Any


class ProbeOut(BaseModel):
    status: str
    detail: str


class ProbeGroupsOut(BaseModel):
    groups: list[str]


class KeypairOut(BaseModel):
    certificate_pem: str
    fingerprint: str
