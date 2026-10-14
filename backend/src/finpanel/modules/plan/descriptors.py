"""What the plan module registers with core: its rounding setting, the checklist's sync hook
and what an account's deletion takes from the plan."""

from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import (
    SettingDescriptor,
    SettingsRegistry,
    SyncHookContext,
    account_dependents,
    settings_registry,
    sync_hooks,
)
from finpanel.modules.plan import accounts, matching
from finpanel.modules.plan.compute import ROUNDING_STEPS

ROUNDING_KEY = "plan.rounding_step"


def _rounding(value: Any) -> None:
    if value not in ROUNDING_STEPS:
        raise ValueError(f"must be one of {', '.join(ROUNDING_STEPS)}")


async def _checklist(session: AsyncSession, ctx: SyncHookContext) -> None:
    # A changed entry's line is decided again: the match rested on what the entry said before.
    today = date.today()
    await matching.release_changed(session, ctx.household_id, ctx.transaction_ids, today)
    await matching.match_open_plans(session, ctx.household_id, today)


def register(reg: SettingsRegistry = settings_registry) -> None:
    """Idempotent. Called after the expenses descriptors, by the API and by the worker."""
    if not reg.has(ROUNDING_KEY):
        reg.register(
            SettingDescriptor(
                ROUNDING_KEY,
                "string",
                default="none",
                label_key="settings.plan.rounding",
                group="plan",
                validator=_rounding,
            )
        )
    sync_hooks.register("plan.checklist", _checklist)
    account_dependents.register("plan", accounts.deletion_counts)
