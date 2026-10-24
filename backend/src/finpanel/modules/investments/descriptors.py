"""Registrations for the investments module: its internal setting, its jobs, what an
account's deletion takes from it, and what it does before one."""

from __future__ import annotations

from finpanel.core.registry import (
    SettingDescriptor,
    SettingsRegistry,
    account_deleting,
    account_dependents,
    settings_registry,
)
from finpanel.modules.investments import jobs, service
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
    account_dependents.register("investments", service.deletion_counts)
    account_deleting.register("investments", service.before_account_deleted)
