from __future__ import annotations

from finpanel.core.registry import account_owner_changing, tracker_facts
from finpanel.modules.trackers import facts, service


def register() -> None:
    """Idempotent: the API and the worker both call it."""
    tracker_facts.register(facts.build)
    account_owner_changing.register("trackers", service.before_owner_changed)
