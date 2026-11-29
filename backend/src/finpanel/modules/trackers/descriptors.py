from __future__ import annotations

from finpanel.core.registry import tracker_facts
from finpanel.modules.trackers import facts


def register() -> None:
    """Idempotent: the API and the worker both call it."""
    tracker_facts.register(facts.build)
