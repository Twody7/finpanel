import base64
from pathlib import Path

import pytest
from sqlalchemy.engine import make_url

from finpanel.core.config import Settings


def _base() -> dict[str, str]:
    return {
        "FINPANEL_PUBLIC_URL": "https://fp.example.com",
        "FINPANEL_MASTER_KEY": base64.b64encode(b"k" * 32).decode(),
        "DATABASE_URL": "postgresql+asyncpg://u:p@localhost/db",
    }


def test_defaults_are_production_and_30_minute_idle(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("FINPANEL_ENV", raising=False)
    s = Settings()
    assert s.env == "production"
    assert s.session_idle_minutes == 30
    assert s.session_max_hours == 12


def test_production_rejects_http_public_url(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("FINPANEL_ENV", "production")
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "http://fp.example.com")
    with pytest.raises(ValueError, match="https"):
        Settings()


def test_development_allows_http(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "http://localhost:5173")
    monkeypatch.setenv("FINPANEL_ENV", "development")
    assert Settings().env == "development"


def test_master_key_must_be_32_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("FINPANEL_MASTER_KEY", base64.b64encode(b"short").decode())
    with pytest.raises(ValueError, match="32 bytes"):
        Settings().master_key_bytes()


def test_master_key_from_file(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("FINPANEL_MASTER_KEY")
    f = tmp_path / "key"
    f.write_text(base64.b64encode(b"z" * 32).decode() + "\n")
    monkeypatch.setenv("FINPANEL_MASTER_KEY_FILE", str(f))
    assert Settings().master_key_bytes() == b"z" * 32


def test_missing_master_key_is_an_error(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:  # type: ignore[no-untyped-def]
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("FINPANEL_MASTER_KEY")
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path))  # nothing generated there yet
    with pytest.raises(ValueError, match="FINPANEL_MASTER_KEY"):
        Settings().master_key_bytes()


def test_default_auth_rate_limit_is_10_per_minute(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE", raising=False)
    assert Settings().rate_limit_auth_per_minute == 10
    monkeypatch.delenv("FINPANEL_RATE_LIMIT_API_PER_MINUTE", raising=False)
    assert Settings().rate_limit_api_per_minute == 300


def test_api_rate_limit_must_be_positive(monkeypatch: pytest.MonkeyPatch) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_API_PER_MINUTE", "0")
    with pytest.raises(ValueError, match="rate_limit_api_per_minute"):
        Settings()


def test_the_database_password_comes_from_its_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """docker-compose.yml names finpanel's role in DATABASE_URL and leaves its password in the
    file db-init wrote on the key-data volume."""
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    secret = tmp_path / "database.password"
    secret.write_text("s3cret/with:odd@chars\n")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://finpanel_app@db:5432/finpanel")
    monkeypatch.setenv("FINPANEL_DATABASE_PASSWORD_FILE", str(secret))
    url = make_url(Settings().database_url.get_secret_value())
    assert (url.username, url.password, url.host, url.database) == (
        "finpanel_app",
        "s3cret/with:odd@chars",
        "db",
        "finpanel",
    )


def test_a_missing_database_password_file_says_what_writes_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    for k, v in _base().items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("FINPANEL_DATABASE_PASSWORD_FILE", str(tmp_path / "missing"))
    with pytest.raises(ValueError, match="db-init"):
        Settings()
