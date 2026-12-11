"""Registrations for the investments module: its settings, its jobs, the Kraken accounts
Sync all queues, what an account's deletion takes from it, and what it does before one or an
archive; what a child holds, and what it does before an account changes hands or a child is
removed."""

from __future__ import annotations

from finpanel.core.registry import (
    SettingDescriptor,
    SettingsRegistry,
    account_archiving,
    account_deleting,
    account_dependents,
    account_owner_changing,
    child_deleting,
    child_dependents,
    external_sync,
    settings_registry,
)
from finpanel.modules.investments import jobs, service
from finpanel.modules.investments.exchange import jobs as exchange_jobs
from finpanel.modules.investments.exchange import service as exchange
from finpanel.modules.investments.logos.service import ENABLED_KEY as FETCH_LOGOS
from finpanel.modules.investments.pricing.service import GROUP, USAGE_KEY
from finpanel.modules.investments.sectors import ENABLED_KEY as FETCH_SECTORS

SETTINGS = (
    # Alpha Vantage's requests today, against its free tier's 25 (`pricing.service.budget_take`).
    SettingDescriptor(USAGE_KEY, "json", group=GROUP, internal=True),
    # Whether finpanel downloads each listing's logo (`logos.service`); off, it asks nothing
    # and still serves the logos it kept. In the Price providers card, beside the sources.
    SettingDescriptor(
        FETCH_LOGOS,
        "boolean",
        default=True,
        label_key="settings.pricing.fetch_logos",
        group=GROUP,
    ),
    # Whether finpanel asks Yahoo for each listing's sectors (`sectors`); off, it asks nothing
    # and the overview has no split by sector. Beside the logos' switch.
    SettingDescriptor(
        FETCH_SECTORS,
        "boolean",
        default=True,
        label_key="settings.pricing.fetch_sectors",
        group=GROUP,
    ),
)


def register(reg: SettingsRegistry = settings_registry) -> None:
    """Idempotent: the API and the worker both call it."""
    for desc in SETTINGS:
        if not reg.has(desc.key):
            reg.register(desc)
    jobs.register()
    exchange_jobs.register()
    # Sync all queues each connected Kraken account's sync beside the banks'.
    external_sync.register(
        "investments.kraken",
        exchange.sync_targets,
        exchange.connection_statuses,
        exchange.skipped_targets,
        exchange.retry_times,
    )
    account_dependents.register("investments", service.deletion_counts)
    account_deleting.register("investments", service.before_account_deleted)
    # Archiving a Kraken account forgets its key.
    account_archiving.register("investments", exchange.before_account_archived)
    child_dependents.register("investments", service.child_counts)
    account_owner_changing.register("investments", service.before_owner_changed)
    child_deleting.register("investments", service.before_child_removed)
