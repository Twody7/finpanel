"""The flag the api raises while a restore replaces the database, and the worker's answer.

The api and the worker both mount the key-data volume at FINPANEL_DATA_DIR, so a file there is
how the api tells the worker to stop taking work, and how the worker says it has stopped. It
finishes the job in hand, closes its connections, writes the acknowledgement and exits. Docker
starts it again, and it waits until the flag is lowered. These are files, not database rows,
because the database is what is being replaced. The flag is not the restore's lock: one api
process runs restores, behind an in-process lock (`modules/backup/restore.py`).
"""

from __future__ import annotations

import asyncio
import os
import time
from pathlib import Path

FLAG = "restore-in-progress"
ACK = "worker-parked"


def _touch(path: Path) -> None:
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.close(fd)


def raise_flag(data_dir: Path) -> None:
    """Tells the worker to park. An acknowledgement left from an earlier restore goes first."""
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / ACK).unlink(missing_ok=True)
    _touch(data_dir / FLAG)


def lower_flag(data_dir: Path) -> None:
    (data_dir / FLAG).unlink(missing_ok=True)
    (data_dir / ACK).unlink(missing_ok=True)


def is_raised(data_dir: Path) -> bool:
    return (data_dir / FLAG).exists()


def acknowledge(data_dir: Path) -> None:
    """The worker's "nothing running, no connection open". Only while the flag is raised, so
    no stale answer can wait for the next restore."""
    if is_raised(data_dir):
        _touch(data_dir / ACK)


# ASYNC109: the timeout is the thing being waited out (a file another process writes), not a
# cap on an awaitable a caller could wrap in asyncio.timeout; the answer False is the result.
async def wait_for_ack(data_dir: Path, timeout: float, poll: float = 1.0) -> bool:  # noqa: ASYNC109
    """True once the worker has acknowledged, False when `timeout` seconds pass first. No sleep
    runs past the deadline: the last one is cut to the time left."""
    deadline = time.monotonic() + timeout
    while True:
        if (data_dir / ACK).exists():
            return True
        left = deadline - time.monotonic()
        if left <= 0:
            return False
        await asyncio.sleep(min(poll, left))
