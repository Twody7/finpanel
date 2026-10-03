from __future__ import annotations

import uuid

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import SyncHookContext, SyncHookRegistry


async def _a(session: AsyncSession, ctx: SyncHookContext) -> None:
    return None


async def _b(session: AsyncSession, ctx: SyncHookContext) -> None:
    return None


def test_hooks_run_in_registration_order_and_re_registering_replaces() -> None:
    reg = SyncHookRegistry()
    reg.register("first", _a)
    reg.register("second", _b)
    reg.register("first", _b)
    assert [name for name, _ in reg.all()] == ["first", "second"]
    assert reg.all()[0][1] is _b


def test_context_is_immutable() -> None:
    ctx = SyncHookContext(uuid.uuid4(), uuid.uuid4(), (uuid.uuid4(),))
    assert isinstance(ctx.transaction_ids, tuple)
