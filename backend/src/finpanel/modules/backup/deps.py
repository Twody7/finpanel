"""A restore's moving parts as FastAPI dependencies, so the tests can stand in for them."""

from __future__ import annotations

import os
import signal
from collections.abc import Callable

from fastapi import Depends, Request

from finpanel.core import restore_gate
from finpanel.core.config import Settings
from finpanel.core.deps import app_settings
from finpanel.modules.backup import restore


def worker_gate(settings: Settings = Depends(app_settings)) -> restore.Gate:
    """Waits, for the seconds the restore allows (at most WORKER_PARK_TIMEOUT_S), for the
    worker to finish the job in hand and park."""

    async def gate(seconds: float) -> bool:
        return await restore_gate.wait_for_ack(settings.data_dir, seconds)

    return gate


def safety(request: Request) -> restore.Safety:
    return restore.safety_backup(request.app.state.session_factory)


def setup_safety(request: Request) -> restore.Safety:
    """The safety backup before a fresh install's restore: its failure can't point to Admin."""
    return restore.safety_backup(request.app.state.session_factory, via="setup")


def _exit_after_response() -> None:
    """SIGTERM to this api process once the response is out. uvicorn shuts down cleanly, the
    process exits, and Docker's `restart: unless-stopped` starts the api again on the restored
    database and key. (Under `uvicorn --reload` the reloader doesn't: restart it by hand.)"""
    os.kill(os.getpid(), signal.SIGTERM)


def restarter() -> Callable[[], None]:
    return _exit_after_response
