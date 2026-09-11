from __future__ import annotations

import uuid
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from finpanel.modules.auth.passwords import PASSWORD_MAX_LENGTH, check_password_complexity


class SetupStatus(BaseModel):
    needs_bootstrap: bool
    setup_completed: bool
    # Always true today; kept explicit so the wizard can ask for the token up front.
    bootstrap_token_required: bool


class BootstrapRequest(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9._-]+$")
    password: str = Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)
    bootstrap_token: str | None = None

    @field_validator("password")
    @classmethod
    def _complexity(cls, v: str) -> str:
        return check_password_complexity(v)


SetupStep = Literal["encryption", "household", "integrations", "categories"]
StepOutcome = Literal["done", "skipped"]


class HouseholdOut(BaseModel):
    id: uuid.UUID
    name: str
    base_currency: str
    locale: str
    number_format: str
    setup_completed: bool
    setup_progress: dict[SetupStep, StepOutcome]


class SetupProgressIn(BaseModel):
    """Replaces the stored map wholesale; a step absent from it is back to "to do"."""

    steps: dict[SetupStep, StepOutcome]


class HouseholdPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    base_currency: str | None = Field(default=None, pattern=r"^[A-Z]{3}$")
    locale: str | None = Field(default=None, pattern=r"^[a-z]{2}(-[A-Z]{2})?$")
    number_format: Literal["auto", "pt-PT", "en-US"] | None = None


class EncryptionKeyOut(BaseModel):
    """The wizard's Encryption step. `key` is present only for a key finpanel generated itself
    and only until the owner acknowledges having saved it; operator-provided keys are never
    sent back."""

    source: Literal["env", "file", "generated"]
    acknowledged: bool
    key: str | None
    # True when a generated key can no longer be shown here (setup finished, or the reveal
    # window after account creation has passed) and the owner should read it on the server.
    expired: bool
