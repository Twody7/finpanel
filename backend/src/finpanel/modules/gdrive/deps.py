from __future__ import annotations

import time
from collections.abc import Callable

from fastapi import Request

from finpanel.modules.gdrive.service import PendingStore


def get_clock() -> Callable[[], float]:
    """The device flow's clock (monotonic seconds); tests move a stand-in by hand."""
    return time.monotonic


def pending_store(request: Request) -> PendingStore:
    # The pending connect lives in this one api process: keep the api on a single worker.
    store: PendingStore | None = getattr(request.app.state, "gdrive_pending", None)
    if store is None:
        store = PendingStore()
        request.app.state.gdrive_pending = store
    return store
