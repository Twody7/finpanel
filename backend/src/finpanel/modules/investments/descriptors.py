"""Registrations for the investments module (settings, jobs, dependents); added task by task."""

from __future__ import annotations

from finpanel.core.registry import SettingDescriptor, SettingsRegistry, settings_registry
from finpanel.modules.investments import jobs
from finpanel.modules.investments.pricing.service import GROUP, USAGE_KEY

SETTINGS = (
    # Alpha Vantage's requests today, against its free tier's 25 (`pricing.service.budget_take`).
    SettingDescriptor(USAGE_KEY, "json", group=GROUP, internal=True),
)


def register(reg: SettingsRegistry = settings_registry) -> None:
    """Idempotent: the API and the worker both call it."""
    for desc in SETTINGS:
        if not reg.has(desc.key):
            reg.register(desc)
    jobs.register()
