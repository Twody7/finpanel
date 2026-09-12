from __future__ import annotations

import base64
import stat
from pathlib import Path

import pytest

from finpanel.core import master_key
from finpanel.core.config import Settings


def _env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, **extra: str) -> None:
    monkeypatch.delenv("FINPANEL_MASTER_KEY", raising=False)
    monkeypatch.delenv("FINPANEL_MASTER_KEY_FILE", raising=False)
    monkeypatch.setenv("FINPANEL_ENV", "development")
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "http://localhost")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://u:p@localhost/db")
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path / "data"))
    for k, v in extra.items():
        monkeypatch.setenv(k, v)


def test_env_var_wins_and_nothing_is_written(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path, FINPANEL_MASTER_KEY=base64.b64encode(b"e" * 32).decode())
    mk = master_key.resolve(Settings(), create=True)
    assert mk.source == "env" and mk.key == b"e" * 32
    assert not (tmp_path / "data").exists()


def test_operator_file_is_reported_as_file(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    f = tmp_path / "secret"
    f.write_text(base64.b64encode(b"f" * 32).decode() + "\n")
    _env(monkeypatch, tmp_path, FINPANEL_MASTER_KEY_FILE=str(f))
    mk = master_key.resolve(Settings(), create=True)
    assert mk.source == "file" and mk.key == b"f" * 32


def test_generates_once_with_private_permissions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    first = master_key.resolve(settings, create=True)
    path = master_key.generated_key_path(settings)
    assert first.source == "generated" and len(first.key) == 32
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    assert path.read_text().strip() == first.encoded
    # A second start (or the worker) reads the same key instead of minting a new one.
    second = master_key.resolve(settings, create=False)
    assert second == first


def test_without_create_a_missing_key_is_an_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    with pytest.raises(ValueError, match="no master key"):
        master_key.resolve(Settings(), create=False)


def test_losing_the_creation_race_reads_the_winner(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    path = master_key.generated_key_path(settings)
    winner = base64.b64encode(b"w" * 32).decode()
    real_open = master_key.os.open

    def racing_open(p: str | Path, flags: int, mode: int = 0o777) -> int:
        # Someone else creates the file between our exists() check and our O_EXCL open.
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(winner + "\n")
        return real_open(p, flags, mode)

    monkeypatch.setattr(master_key.os, "open", racing_open)
    mk = master_key.resolve(settings, create=True)
    assert mk.source == "generated" and mk.key == b"w" * 32


def test_generated_file_must_hold_32_bytes(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    path = master_key.generated_key_path(settings)
    path.parent.mkdir(parents=True)
    path.write_text(base64.b64encode(b"short").decode())
    with pytest.raises(ValueError, match="32 bytes"):
        master_key.resolve(settings, create=True)


def test_generation_needs_a_writable_data_dir(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Regression: the image must ship /data owned by the runtime user, or a fresh install
    (no FINPANEL_MASTER_KEY) cannot create its key. Simulated with a read-only directory."""
    _env(monkeypatch, tmp_path)
    settings = Settings()
    data_dir = settings.data_dir
    data_dir.mkdir(parents=True)
    data_dir.chmod(0o500)
    try:
        with pytest.raises(PermissionError):
            master_key.resolve(settings, create=True)
    finally:
        data_dir.chmod(0o700)
