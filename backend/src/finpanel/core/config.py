from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy.engine import make_url


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="FINPANEL_", extra="ignore")

    env: Literal["production", "development"] = "production"
    public_url: str
    # Extra Host names the API answers for beside public_url's, comma-separated
    # (core/hosts.py): a LAN name under a real TLD, a second proxy's name.
    allowed_hosts: str = ""
    master_key: SecretStr | None = None
    master_key_file: Path | None = None
    # Where finpanel keeps a master key it generated itself (see core/master_key.py).
    data_dir: Path = Path("/data")
    # Inside the worker's container, where docker-compose.yml mounts the host's backups
    # folder. (FINPANEL_BACKUP_DIR is a different variable: the HOST folder, read by compose.)
    backups_path: Path = Path("/backups")
    # PostgreSQL 16's pg_dump, installed by backend/Dockerfile; called by absolute path so
    # Debian's version-picking wrapper is never involved.
    pg_dump: str = "/usr/lib/postgresql/16/bin/pg_dump"
    # psql from the same postgresql-client-16 package: the in-app restore loads a backup into
    # a scratch database with it (modules/backup/scratch.py).
    psql: str = "/usr/lib/postgresql/16/bin/psql"
    database_url: SecretStr = Field(validation_alias="DATABASE_URL")
    # The password of DATABASE_URL's user, read from this file (docker-compose.yml: the one
    # db-init writes on the key-data volume, modules/backup/dbrole.py) into database_url.
    database_password_file: Path | None = None
    session_idle_minutes: int = 30
    session_max_hours: int = 12
    log_level: str = "INFO"
    bootstrap_token: SecretStr | None = None
    audit_retention_days: int = 365
    rate_limit_auth_per_minute: int = Field(default=10, ge=1, le=100_000)
    rate_limit_api_per_minute: int = Field(default=300, ge=1, le=100_000)

    @field_validator("public_url")
    @classmethod
    def _strip_slash(cls, v: str) -> str:
        return v.rstrip("/")

    @model_validator(mode="after")
    def _https_in_production(self) -> Settings:
        if self.env == "production" and not self.public_url.startswith("https://"):
            raise ValueError("FINPANEL_PUBLIC_URL must use https in production")
        return self

    @model_validator(mode="after")
    def _database_password(self) -> Settings:
        if self.database_password_file is None:
            return self
        try:
            password = self.database_password_file.read_text().strip()
        except OSError:
            password = ""
        if not password:
            raise ValueError(
                "FINPANEL_DATABASE_PASSWORD_FILE is missing or empty: db-init writes it "
                "(docker compose up starts db-init before the api)"
            )
        url = make_url(self.database_url.get_secret_value()).set(password=password)
        self.database_url = SecretStr(url.render_as_string(hide_password=False))
        return self

    @property
    def is_dev(self) -> bool:
        return self.env == "development"

    def master_key_bytes(self) -> bytes:
        """The master key from the environment, a provided file, or an already generated file.

        Never generates one: tools that run outside the api/worker (key rotation) must not
        mint a key by accident. The api and worker use `master_key.resolve(create=True)`.
        """
        from finpanel.core import master_key  # local import: master_key imports Settings

        return master_key.resolve(self, create=False).key


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()


def reset_settings_cache() -> None:
    get_settings.cache_clear()
