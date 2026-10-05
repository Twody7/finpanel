"""What this module registers with core: the hooks that sort entries as bank sync stores them."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import SyncHookContext, sync_floors, sync_hooks
from finpanel.modules.expenses import imports, rules, transfers


async def _pair(session: AsyncSession, ctx: SyncHookContext) -> None:
    await transfers.pair_transfers(session, ctx.household_id, ctx.transaction_ids)


async def _rules(session: AsyncSession, ctx: SyncHookContext) -> None:
    await rules.apply_rules(session, ctx.household_id, ids=ctx.transaction_ids)


def register() -> None:
    """Idempotent. Transfers first: a matched pair is stronger evidence than a text rule."""
    sync_hooks.register("expenses.transfers", _pair)
    sync_hooks.register("expenses.rules", _rules)
    # Imported months come from the spreadsheet: their transactions are never fetched.
    sync_floors.register("expenses.imports", imports.first_unimported_month)
