"""The scheduled price refresh, and the valuation snapshots.

Hourly at :10. Crypto trades round the clock and is priced every run; stocks, ETFs and funds
only at 08, 12, 16 and 20 UTC on weekdays, which keeps Alpha Vantage's 25 requests a day
enough. The ECB's rates ride along: all of history once while `fx_rate` is empty, then the
daily file at 16:10 UTC.

The run never fails because prices were unavailable: a source with no answer is a count in the
result, and the next run asks again.

`investments.snapshot` runs at 23:30 UTC and writes the day's snapshots, catching up from the
last one written (a missed day, or an entry recorded after the run). `{"from": "YYYY-MM-DD"}`
recomputes from that day to today, after a backdated entry; `{"backfill": true}` values the
year so far (`valuation.backfill`). A recompute rewrites `valuation_snapshot` only: a closed
month's `investment_month_close` stays the figure it was closed with. Snapshot writes hold one
advisory lock (`valuation._write`), so two runs never interleave.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import fx, prices, valuation
from finpanel.modules.investments.models import FxRate
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.investments")

JOB_NAME = "investments.refresh_prices"
SNAPSHOT_JOB = valuation.JOB_NAME
MARKET_HOURS = (8, 12, 16, 20)
FX_DAILY_HOUR = 16


RUN_MINUTE = 10


def _now() -> datetime:
    return datetime.now(UTC)


def refreshes(kind: str, at: datetime) -> bool:
    """Whether a run at `at` (UTC) prices instruments of this kind: crypto every run, the
    others only in market hours on weekdays. The one place the schedule lives."""
    if kind == "crypto":
        return True
    return at.weekday() < 5 and at.hour in MARKET_HOURS


def next_refresh_at(kind: str, now: datetime) -> datetime:
    """The first run after `now` that prices this kind."""
    at = now.astimezone(UTC).replace(minute=RUN_MINUTE, second=0, microsecond=0)
    if at <= now:
        at += timedelta(hours=1)
    # Crypto is the next run; a market kind at most a weekend away.
    while not refreshes(kind, at):
        at += timedelta(hours=1)
    return at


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
    # None: every kind. Off market hours only the kinds that trade round the clock.
    kinds: set[str] | None = None if refreshes("stock", now) else {"crypto"}
    fx_rows = await _refresh_fx(ctx, now)

    refreshed = failed = 0
    async with _pricing(ctx) as pricing, ctx.session_factory() as session:
        for household_id in await _households(session):
            result = await prices.refresh(session, pricing, household_id, kinds=kinds)
            # The rows are written after the requests, in their own short commit.
            await session.commit()
            refreshed += result.refreshed
            failed += result.failed
    return {"status": "ok", "refreshed": refreshed, "failed": failed, "fx_rows": fx_rows}


@asynccontextmanager
async def _pricing(ctx: JobContext) -> AsyncIterator[Pricing]:
    """The price sources. The Alpha Vantage budget is written on a session of its own and
    committed before any request goes out: a long run never holds that row's lock."""
    async with ctx.session_factory() as budget_session:
        settings = SettingsService(budget_session, ctx.data_keys)
        pricing = await pricing_service.FACTORY(settings)
        pricing.after_budget_write = budget_session.commit
        try:
            yield pricing
        finally:
            await pricing.aclose()


async def _households(session: AsyncSession) -> list[uuid.UUID]:
    return await household_service.household_ids(session)


def _from(payload: dict[str, Any], today: date) -> date | None:
    """The day a recompute starts: within the last `valuation.MAX_DAYS` days, never after
    today. None when the payload's `from` isn't a date."""
    try:
        start = date.fromisoformat(str(payload["from"]))
    except ValueError:
        return None
    return min(max(start, today - timedelta(days=valuation.MAX_DAYS)), today)


async def snapshot(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    today = valuation.today()
    written = 0
    if payload.get("backfill"):
        async with _pricing(ctx) as pricing, ctx.session_factory() as session:
            for household_id in await _households(session):
                written += await valuation.backfill(session, pricing, household_id)
                await session.commit()
        return {"status": "ok", "written": written}
    if "from" in payload:
        start = _from(payload, today)
        if start is None:
            # Only finpanel queues these: a bad one is a bug or tampering, and recomputes
            # nothing. The next daily run still writes the day.
            log.warning("snapshot recompute ignored: from is not a date")
            return {"status": "ignored", "written": 0}
        async with _pricing(ctx) as pricing, ctx.session_factory() as session:
            for household_id in await _households(session):
                # A backdated entry may be in a listing whose closes don't go back that far.
                await valuation.load_history(session, pricing, household_id, start, today)
                await session.commit()
                written += await valuation.write_snapshots(session, household_id, start, today)
                await session.commit()
        return {"status": "ok", "written": written}
    async with ctx.session_factory() as session:
        for household_id in await _households(session):
            # From the last day written: a missed run, or an entry recorded after it.
            last = await valuation.last_snapshot_day(session, household_id)
            start = (
                today
                if last is None
                else max(min(last, today), today - timedelta(days=valuation.MAX_DAYS))
            )
            written += await valuation.write_snapshots(session, household_id, start, today)
            await session.commit()
    return {"status": "ok", "written": written}


def register() -> None:
    """Idempotent, so the API and the worker can both call it."""
    known = {d.name for d in job_registry.all()}
    if JOB_NAME not in known:
        job_registry.register(
            JobDescriptor(
                JOB_NAME,
                refresh_prices,
                {"trigger": "cron", "minute": RUN_MINUTE},
                "Refresh investment prices and exchange rates",
            )
        )
    if SNAPSHOT_JOB not in known:
        job_registry.register(
            JobDescriptor(
                SNAPSHOT_JOB,
                snapshot,
                {"trigger": "cron", "hour": 23, "minute": 30},
                "Value investments for the day",
            )
        )
