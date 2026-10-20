from __future__ import annotations

import stat
import time
from pathlib import Path

from finpanel.core import restore_gate


def test_the_flag_is_raised_and_lowered_on_the_shared_volume(tmp_path: Path) -> None:
    assert not restore_gate.is_raised(tmp_path)
    restore_gate.raise_flag(tmp_path)
    assert restore_gate.is_raised(tmp_path)
    assert stat.S_IMODE((tmp_path / restore_gate.FLAG).stat().st_mode) == 0o600
    restore_gate.lower_flag(tmp_path)
    assert not restore_gate.is_raised(tmp_path)


def test_the_worker_acknowledges_only_a_raised_flag(tmp_path: Path) -> None:
    restore_gate.acknowledge(tmp_path)
    assert not (tmp_path / restore_gate.ACK).exists()
    restore_gate.raise_flag(tmp_path)
    restore_gate.acknowledge(tmp_path)
    assert (tmp_path / restore_gate.ACK).exists()


def test_raising_the_flag_forgets_an_old_acknowledgement(tmp_path: Path) -> None:
    restore_gate.raise_flag(tmp_path)
    restore_gate.acknowledge(tmp_path)
    restore_gate.raise_flag(tmp_path)
    assert not (tmp_path / restore_gate.ACK).exists()


def test_lowering_the_flag_takes_the_acknowledgement_with_it(tmp_path: Path) -> None:
    restore_gate.raise_flag(tmp_path)
    restore_gate.acknowledge(tmp_path)
    restore_gate.lower_flag(tmp_path)
    assert not (tmp_path / restore_gate.ACK).exists()


async def test_waiting_ends_at_the_acknowledgement_or_the_timeout(tmp_path: Path) -> None:
    restore_gate.raise_flag(tmp_path)
    assert await restore_gate.wait_for_ack(tmp_path, timeout=0.05, poll=0.01) is False
    restore_gate.acknowledge(tmp_path)
    # A generous timeout: an acknowledgement already there ends the wait at once.
    assert await restore_gate.wait_for_ack(tmp_path, timeout=5.0, poll=0.01) is True


def test_a_missing_data_dir_reads_as_no_flag(tmp_path: Path) -> None:
    gone = tmp_path / "nowhere"
    assert not restore_gate.is_raised(gone)
    restore_gate.lower_flag(gone)


async def test_waiting_never_sleeps_past_the_timeout(tmp_path: Path) -> None:
    restore_gate.raise_flag(tmp_path)
    started = time.monotonic()
    assert await restore_gate.wait_for_ack(tmp_path, timeout=0.05, poll=30.0) is False
    assert time.monotonic() - started < 5.0
