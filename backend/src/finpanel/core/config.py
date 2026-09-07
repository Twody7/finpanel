from __future__ import annotations

import base64
from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="FINPANEL_", extra="ignore")

    env: Literal["production", "development"] = "production"
    public_url: str
    master_key: SecretStr | None = None
    master_key_file: Path | None = None
    database_url: SecretStr = Field(validation_alias="DATABASE_URL")
    session_idle_minutes: int = 30
    session_max_hours: int = 12
    log_level: str = "INFO"
    bootstrap_token: SecretStr | None = None
    audit_retention_days: int = 365
    rate_limit_auth_per_minute: int = 10

    @field_validator("public_url")
    @classmethod
    def _strip_slash(cls, v: str) -> str:
        return v.rstrip("/")

    @model_validator(mode="after")
    def _https_in_production(self) -> Settings:
        if self.env == "production" and not self.public_url.startswith("https://"):
            raise ValueError("FINPANEL_PUBLIC_URL must use https in production")
        return self

    @property
    def is_dev(self) -> bool:
        return self.env == "development"

    def master_key_bytes(self) -> bytes:
        raw: str | None = None
        if self.master_key is not None and self.master_key.get_secret_value():
            raw = self.master_key.get_secret_value()
        elif self.master_key_file is not None:
            raw = self.master_key_file.read_text().strip()
        if not raw:
            raise ValueError("FINPANEL_MASTER_KEY or FINPANEL_MASTER_KEY_FILE is required")
        key = base64.b64decode(raw)
        if len(key) != 32:
            raise ValueError("master key must decode to exactly 32 bytes")
        return key


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reset_settings_cache() -> None:
    get_settings.cache_clear()
