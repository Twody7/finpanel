from __future__ import annotations

import stat
from pathlib import Path

import pytest

from finpanel.core import bootstrap_token
from finpanel.core.config import Settings


def _env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, **extra: str) -> None:
    monkeypatch.delenv("FINPANEL_BOOTSTRAP_TOKEN", raising=False)
    monkeypatch.setenv("FINPANEL_ENV", "development")
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "http://localhost")
    monkeypatch.setenv("FINPANEL_MASTER_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://u:p@localhost/db")
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path / "data"))
    for k, v in extra.items():
        monkeypatch.setenv(k, v)


def test_env_token_wins_and_cannot_be_rotated(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path, FINPANEL_BOOTSTRAP_TOKEN="chosen-by-operator")
    s = Settings()
    assert bootstrap_token.resolve(s) == "chosen-by-operator"
    assert bootstrap_token.rotate(s) == "chosen-by-operator"
    assert not (tmp_path / "data").exists()


def test_generated_token_is_stable_private_and_rotatable(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    s = Settings()
    first = bootstrap_token.resolve(s)
    path = bootstrap_token.token_path(s)
    assert len(first) >= 32 and path.read_text().strip() == first
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert bootstrap_token.resolve(s) == first  # a restart keeps the same token
    rotated = bootstrap_token.rotate(s)
    assert rotated != first and bootstrap_token.resolve(s) == rotated


def test_announcement_names_the_wizard_url_and_token() -> None:
    text = bootstrap_token.announce("tok-123", "https://fp.example.com")
    assert "https://fp.example.com/setup" in text and "tok-123" in text
