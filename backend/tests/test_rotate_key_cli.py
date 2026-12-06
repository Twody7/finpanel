"""`python -m finpanel.rotate_key` (S3-1, INF-4): keys never on argv, the generated key
replaced in step with the database, and nothing changed when the database refuses."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Iterator
from pathlib import Path

import pytest

from finpanel import rotate_key
from finpanel.core import master_key
from finpanel.core.config import Settings, get_settings, reset_settings_cache
from finpanel.core.db import make_engine, make_session_factory
from finpanel.modules.settings.service import DataKeyProvider, data_key_unwraps

OLD = b"\x01" * 32  # tests/conftest.py's MASTER_KEY
NEW = b"\x07" * 32


async def _ensure_data_key(url: str) -> None:
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            await DataKeyProvider(OLD).get(s)
            await s.commit()
    finally:
        await engine.dispose()


async def _opens(url: str, key: bytes) -> bool:
    engine = make_engine(url)
    try:
        async with make_session_factory(engine)() as s:
            return await data_key_unwraps(s, key)
    finally:
        await engine.dispose()


@pytest.fixture
def settings(pg_url: str) -> Iterator[Settings]:
    asyncio.run(_ensure_data_key(pg_url))
    s = get_settings()
    yield s
    # Put the suite's key back, whatever the test left: later tests' app uses OLD.
    if asyncio.run(_opens(pg_url, NEW)) and not asyncio.run(_opens(pg_url, OLD)):
        asyncio.run(rotate_key._rotate_database(s, NEW, OLD))
    assert asyncio.run(_opens(pg_url, OLD)), "the suite's key no longer opens the data"


def test_keys_are_never_taken_from_the_command_line() -> None:
    with pytest.raises(SystemExit):
        rotate_key.main(["--old", "x", "--new", "y"])


def test_a_set_key_is_replaced_by_the_one_read_from_stdin(settings: Settings, pg_url: str) -> None:
    message = rotate_key.rotate(settings, read_key=lambda: NEW)
    assert asyncio.run(_opens(pg_url, NEW)) and not asyncio.run(_opens(pg_url, OLD))
    assert "FINPANEL_MASTER_KEY" in message and "old key" in message
    assert base64.b64encode(NEW).decode() not in message


def test_a_malformed_new_key_is_refused() -> None:
    with pytest.raises(rotate_key.RotationRefusedError, match="openssl rand"):
        rotate_key.read_new_key(lambda: base64.b64encode(b"short").decode())
    assert rotate_key.read_new_key(lambda: " " + base64.b64encode(NEW).decode() + "\n") == NEW


def _generated(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, key: bytes) -> Settings:
    monkeypatch.delenv("FINPANEL_MASTER_KEY")
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path))
    reset_settings_cache()
    s = get_settings()
    master_key.generated_key_path(s).write_text(base64.b64encode(key).decode() + "\n")
    return s


def test_a_generated_key_is_replaced_and_the_old_one_kept(
    settings: Settings, pg_url: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    s = _generated(monkeypatch, tmp_path, OLD)
    message = rotate_key.rotate(s)
    new = master_key.resolve(s, create=False).key
    assert new != OLD
    assert asyncio.run(_opens(pg_url, new)) and not asyncio.run(_opens(pg_url, OLD))
    assert not master_key.staged_key_path(s).exists()
    kept = list(tmp_path.glob(master_key.ROTATED_PREFIX + "*"))
    assert len(kept) == 1 and master_key.parse(kept[0].read_text()) == OLD
    assert kept[0].name in message
    asyncio.run(rotate_key._rotate_database(s, new, OLD))


def test_a_refused_rotation_changes_no_file(
    settings: Settings, pg_url: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    wrong = b"\x09" * 32
    s = _generated(monkeypatch, tmp_path, wrong)
    with pytest.raises(rotate_key.RotationRefusedError, match="does not match"):
        rotate_key.rotate(s)
    assert master_key.resolve(s, create=False).key == wrong
    assert sorted(p.name for p in tmp_path.iterdir()) == ["master.key"]
    assert asyncio.run(_opens(pg_url, OLD))
