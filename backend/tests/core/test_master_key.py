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
    monkeypatch.setattr(master_key, "READ_PAUSE_S", 0)
    with pytest.raises(ValueError, match="empty or damaged"):
        master_key.resolve(settings, create=True)


def test_generated_key_is_synced_before_it_is_used(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # S3-10: the new key wraps the data key in Postgres at once; a power cut must not leave
    # master.key empty on disk.
    _env(monkeypatch, tmp_path)
    settings = Settings()
    synced: list[int] = []
    real_fsync = master_key.os.fsync
    monkeypatch.setattr(master_key.os, "fsync", lambda fd: (synced.append(fd), real_fsync(fd)))
    master_key.resolve(settings, create=True)
    assert len(synced) >= 2  # the file, then its directory


def test_losing_the_race_waits_for_the_winner_to_write(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # S3-10: the winner creates master.key empty, then writes it; the loser must not read the
    # empty file as a key (and crash-loop).
    import threading

    _env(monkeypatch, tmp_path)
    settings = Settings()
    path = master_key.generated_key_path(settings)
    winner = base64.b64encode(b"w" * 32).decode()
    real_open = master_key.os.open

    def racing_open(p: object, flags: int, mode: int = 0o777) -> int:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("")
        threading.Timer(0.3, lambda: path.write_text(winner + "\n")).start()
        return real_open(p, flags, mode)

    monkeypatch.setattr(master_key.os, "open", racing_open)
    monkeypatch.setattr(master_key, "READ_PAUSE_S", 0.05)
    mk = master_key.resolve(settings, create=True)
    assert mk.key == b"w" * 32


def test_an_empty_key_file_is_refused_with_what_to_do(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    path = master_key.generated_key_path(settings)
    path.parent.mkdir(parents=True)
    path.write_text("")
    monkeypatch.setattr(master_key, "READ_PAUSE_S", 0)
    with pytest.raises(ValueError, match="empty or damaged"):
        master_key.resolve(settings, create=False)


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


def test_a_pasted_key_may_carry_spaces_and_line_breaks() -> None:
    text = base64.b64encode(b"k" * 32).decode()
    assert master_key.parse(f"  {text[:20]}\n{text[20:]} \n") == b"k" * 32


@pytest.mark.parametrize(
    "text",
    ["", "not base64 at all!", base64.b64encode(b"k" * 31).decode(), "é" * 44],
)
def test_anything_but_a_32_byte_key_is_refused_without_quoting_it(text: str) -> None:
    with pytest.raises(ValueError) as caught:
        master_key.parse(text)
    assert str(caught.value) == "not a finpanel encryption key"
    assert caught.value.__cause__ is None


def test_a_staged_key_replaces_the_generated_one_only_when_committed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    old = master_key.resolve(settings, create=True)
    master_key.stage(settings, b"n" * 32)
    staged = tmp_path / "data" / master_key.STAGED_FILENAME
    assert stat.S_IMODE(staged.stat().st_mode) == 0o600
    assert master_key.resolve(settings, create=False).key == old.key
    master_key.commit_staged(settings)
    now = master_key.resolve(settings, create=False)
    assert now.key == b"n" * 32 and now.source == "generated"
    assert not staged.exists()
    assert stat.S_IMODE((tmp_path / "data" / "master.key").stat().st_mode) == 0o600


def test_a_discarded_stage_leaves_the_key_alone(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    old = master_key.resolve(settings, create=True)
    master_key.stage(settings, b"n" * 32)
    master_key.discard_staged(settings)
    master_key.discard_staged(settings)  # twice is fine
    assert master_key.resolve(settings, create=False).key == old.key


def test_a_master_keys_repr_never_shows_the_key() -> None:
    from finpanel.core.master_key import MasterKey

    key = MasterKey(b"\x07" * 32, "generated")
    assert repr(key.key) not in repr(key) and key.encoded not in repr(key)


STAMP = "20261019-031500-123456"


def test_a_restore_keeps_the_generated_key_it_replaces_privately_and_synced(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    old = master_key.resolve(settings, create=True)
    synced: list[int] = []
    real_fsync = master_key.os.fsync

    def fsync(fd: int) -> None:
        synced.append(fd)
        real_fsync(fd)

    monkeypatch.setattr(master_key.os, "fsync", fsync)
    kept = master_key.keep_generated(settings, STAMP)
    assert kept == tmp_path / "data" / f"master.key.before-restore-{STAMP}"
    assert kept.read_text().strip() == old.encoded
    assert stat.S_IMODE(kept.stat().st_mode) == 0o600
    assert len(synced) == 2  # the file, then its directory
    # The key in use is untouched, and committing a new one never takes the kept copy along.
    master_key.stage(settings, b"n" * 32)
    master_key.commit_staged(settings)
    assert master_key.resolve(settings, create=False).key == b"n" * 32
    assert kept.read_text().strip() == old.encoded
    # Neither clearing a stage nor anything else here removes it.
    master_key.discard_staged(settings)
    assert kept.exists()


def test_a_kept_key_is_never_the_key_in_use(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """With master.key gone, a kept copy beside it is not picked up: no key, or a new one."""
    _env(monkeypatch, tmp_path)
    settings = Settings()
    old = master_key.resolve(settings, create=True)
    kept = master_key.keep_generated(settings, STAMP)
    master_key.generated_key_path(settings).unlink()
    with pytest.raises(ValueError, match="no master key"):
        master_key.resolve(settings, create=False)
    fresh = master_key.resolve(settings, create=True)
    assert fresh.key != old.key
    assert kept.read_text().strip() == old.encoded


@pytest.mark.parametrize("stamp", ["../master", "20261019", "20261019-031500-1234567", ""])
def test_a_kept_keys_name_is_only_ever_a_backups_timestamp(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, stamp: str
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    master_key.resolve(settings, create=True)
    with pytest.raises(ValueError):
        master_key.keep_generated(settings, stamp)
    assert sorted(p.name for p in (tmp_path / "data").iterdir()) == ["master.key"]


def test_a_kept_key_is_never_overwritten(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    old = master_key.resolve(settings, create=True)
    kept = master_key.keep_generated(settings, STAMP)
    master_key.generated_key_path(settings).write_text(base64.b64encode(b"z" * 32).decode() + "\n")
    with pytest.raises(FileExistsError):
        master_key.keep_generated(settings, STAMP)
    assert kept.read_text().strip() == old.encoded


def test_a_kept_copy_that_cant_be_written_leaves_no_half_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    master_key.resolve(settings, create=True)

    def full(fd: int, data: bytes) -> int:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(master_key.os, "write", full)
    with pytest.raises(OSError):
        master_key.keep_generated(settings, STAMP)
    assert sorted(p.name for p in (tmp_path / "data").iterdir()) == ["master.key"]


def _short_writes(monkeypatch: pytest.MonkeyPatch, sizes: list[int]) -> None:
    """os.write as a full disk or a signal can make it: a few bytes at a time."""
    real_write = master_key.os.write

    def short(fd: int, data: bytes) -> int:
        n = real_write(fd, bytes(data[:3]))
        sizes.append(n)
        return n

    monkeypatch.setattr(master_key.os, "write", short)


def test_a_staged_key_is_written_whole_even_a_few_bytes_at_a_time(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    master_key.resolve(settings, create=True)
    sizes: list[int] = []
    _short_writes(monkeypatch, sizes)
    master_key.stage(settings, b"n" * 32)
    assert len(sizes) > 1
    master_key.commit_staged(settings)
    assert master_key.resolve(settings, create=False).key == b"n" * 32


def test_a_kept_key_is_written_whole_even_a_few_bytes_at_a_time(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    old = master_key.resolve(settings, create=True)
    sizes: list[int] = []
    _short_writes(monkeypatch, sizes)
    kept = master_key.keep_generated(settings, STAMP)
    assert len(sizes) > 1
    assert kept.read_text() == old.encoded + "\n"


def test_a_write_that_makes_no_progress_fails_rather_than_spin(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _env(monkeypatch, tmp_path)
    settings = Settings()
    master_key.resolve(settings, create=True)
    monkeypatch.setattr(master_key.os, "write", lambda fd, data: 0)
    with pytest.raises(OSError):
        master_key.keep_generated(settings, STAMP)
    with pytest.raises(OSError):
        master_key.stage(settings, b"n" * 32)
    # No half file either way: neither a kept copy nor a stage that commit_staged could install.
    assert sorted(p.name for p in (tmp_path / "data").iterdir()) == ["master.key"]


def test_a_staged_key_is_synced_with_its_directory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # A power cut between a database change and commit_staged must not lose master.key.new.
    _env(monkeypatch, tmp_path)
    settings = Settings()
    synced: list[object] = []
    monkeypatch.setattr(master_key, "_sync_dir", lambda s: synced.append(s))
    master_key.stage(settings, b"n" * 32)
    assert synced == [settings]
