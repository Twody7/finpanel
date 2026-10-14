"""What this module registers with core: the hooks that sort entries as bank sync stores them,
and the two web search settings."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import (
    SettingDescriptor,
    SettingsRegistry,
    SyncHookContext,
    settings_registry,
    sync_floors,
    sync_hooks,
)
from finpanel.modules.expenses import imports, rules, transfers

SEARCH_ENGINE_KEY = "expenses.search_engine"
# Optional: with a key, an entry's web search shows results inside finpanel (websearch.py).
BRAVE_KEY = "search.brave_api_key"
SEARCH_ENGINES = ("google", "duckduckgo", "bing")


async def _pair(session: AsyncSession, ctx: SyncHookContext) -> None:
    await transfers.pair_transfers(session, ctx.household_id, ctx.transaction_ids)


async def _rules(session: AsyncSession, ctx: SyncHookContext) -> None:
    await rules.apply_rules(session, ctx.household_id, ids=ctx.transaction_ids)


def register(reg: SettingsRegistry = settings_registry) -> None:
    """Idempotent. Transfers first: a matched pair is stronger evidence than a text rule."""
    if not reg.has(SEARCH_ENGINE_KEY):
        reg.register(
            SettingDescriptor(
                SEARCH_ENGINE_KEY,
                "string",
                default="google",
                label_key="settings.search.engine",
                group="search",
                choices=SEARCH_ENGINES,
            )
        )
    if not reg.has(BRAVE_KEY):
        reg.register(
            SettingDescriptor(
                BRAVE_KEY,
                "string",
                is_secret=True,
                label_key="settings.search.brave_api_key",
                group="search",
            )
        )
    sync_hooks.register("expenses.transfers", _pair)
    sync_hooks.register("expenses.rules", _rules)
    # Imported months come from the spreadsheet: their transactions are never fetched.
    sync_floors.register("expenses.imports", imports.first_unimported_month)
