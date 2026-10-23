"""The scheduled price refresh.

Hourly at :10. Crypto trades round the clock and is priced every run; stocks, ETFs and funds
only at 08, 12, 16 and 20 UTC on weekdays, which keeps Alpha Vantage's 25 requests a day
enough. The ECB's rates ride along: all of history once while `fx_rate` is empty, then the
daily file at 16:10 UTC.

The run never fails because prices were unavailable: a source with no answer is a count in the
result, and the next run asks again.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import func, select

from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.household.models import Household
from finpanel.modules.investments import fx, prices
from finpanel.modules.investments.models import FxRate
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.investments")

JOB_NAME = "investments.refresh_prices"
MARKET_HOURS = (8, 12, 16, 20)
FX_DAILY_HOUR = 16


def _now() -> datetime:
    return datetime.now(UTC)


async def _refresh_fx(ctx: JobContext, now: datetime) -> int:
    async with ctx.session_factory() as session:
        empty = (await session.execute(select(func.count()).select_from(FxRate))).scalar_one() == 0
        if not empty and now.hour != FX_DAILY_HOUR:
            return 0
        try:
            written = await fx.refresh_rates(session, full=empty)
            await session.commit()
        except fx.FxUnavailable:
            log.warning("ecb rates unavailable")
            return 0
        return written


async def refresh_prices(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    now = _now()
    kinds: set[str] | None = {"crypto"}
    if now.weekday() < 5 and now.hour in MARKET_HOURS:
        kinds = None
    fx_rows = await _refresh_fx(ctx, now)

    refreshed = failed = 0
    # The Alpha Vantage budget is written on a session of its own and committed before any
    # request goes out: the long refresh below never holds that row's lock.
    async with ctx.session_factory() as budget_session:
        settings = SettingsService(budget_session, ctx.data_keys)
        pricing = await pricing_service.FACTORY(settings)
        pricing.after_budget_write = budget_session.commit
        try:
            async with ctx.session_factory() as session:
                for household_id in (await session.execute(select(Household.id))).scalars().all():
                    result = await prices.refresh(session, pricing, household_id, kinds=kinds)
                    # The rows are written after the requests, in their own short commit.
                    await session.commit()
                    refreshed += result.refreshed
                    failed += result.failed
        finally:
            await pricing.aclose()
    return {"status": "ok", "refreshed": refreshed, "failed": failed, "fx_rows": fx_rows}


def register() -> None:
    """Idempotent, so the API and the worker can both call it."""
    if any(d.name == JOB_NAME for d in job_registry.all()):
        return
    job_registry.register(
        JobDescriptor(
            JOB_NAME,
            refresh_prices,
            {"trigger": "cron", "minute": 10},
            "Refresh investment prices and exchange rates",
        )
    )
