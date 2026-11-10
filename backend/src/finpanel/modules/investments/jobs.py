"""The scheduled price refresh, and the valuation snapshots.

Hourly at :10. Crypto trades round the clock and is priced every run; stocks, ETFs and funds
only at 08, 12, 16 and 20 UTC on weekdays, which keeps Alpha Vantage's 25 requests a day
enough. The ECB's rates ride along: caught up whenever their newest day is more than three days
old (all of history while `fx_rate` is empty or the gap is long, else the 90-day file, and the
gap's snapshots recomputed), then the daily file at 16:10 UTC.

A slot the host slept through is made up by the first run after the wake: the stocks are
priced whenever the household's newest quote of them was fetched before the last market slot
(`market_behind`), and the daily rates whenever the newest was stored before the last 16:10.

The run never fails because prices were unavailable: a source with no answer is a count in the
result, and the next run asks again.

Refresh prices (Ruling 52) queues `{"household_id": ..., "force": true}`: that household's held
listings of every kind, whatever the hour, through the same sources, fallbacks and Alpha
Vantage budget. `service.refresh_prices_now` queues it and keeps the five-minute cooldown.

`investments.logos` is queued when a listing is added (`{"instrument_id": ...}`) and fetches
its logo in the worker, so no request waits on CoinGecko or FMP (Ruling 43). Run now, with no
payload, fetches every listing still without one. With `investments.fetch_logos` off it asks
nothing. It has no schedule: the daily snapshot run catches up what it missed.

`investments.sectors` is queued when a listing is added or relisted (`{"instrument_id": ...}`)
and asks Yahoo how it spreads across the sectors, in the worker. On the 1st of each month at
05:40 UTC (and on Run now, with no payload) it asks again for every fund kept a month ago and
every share kept a quarter ago (`sectors.fetch`). With `investments.fetch_sectors` off it asks
nothing.

`investments.snapshot` runs at 23:30 UTC and writes the day's snapshots, catching up from the
last one written (a missed day, or an entry recorded after the run), and from the earliest
`from` of any recompute that failed since the last daily run that succeeded (`_failed_from`),
so a failed recompute never leaves stale snapshots for good. It also drops the listings picked
a day or more ago and never bought (`instruments.prune_unused`), and asks for the logos the
listings are still without (`logos.fetch_missing`, unless `investments.fetch_logos` is off;
never failing the run), and the sectors of the listings with none kept (`sectors.fetch`,
`missing_only`, unless `investments.fetch_sectors` is off; never failing the run either).
`{"from": "YYYY-MM-DD"}` recomputes from that day to today, after a backdated entry (with
`"refreeze": false`, after an account changed hands or a child was removed, it never freezes
a closed month again: Ruling 56); `{"backfill": true}` values the year so far
(`valuation.backfill`). A recompute from a day on or before a closed month's last
day freezes that month again from the rewritten snapshot (`valuation.refreeze_from`). Only a
recompute re-freezes (a ledger change's, a rates catch-up's, or the daily run's redo of a
failed one), valued at the prices then stored; a price correction alone, the plain daily run
and the backfill never touch a close. Snapshot writes hold one advisory lock
(`valuation._lock`, taken by `_write`), so two runs never interleave. An unparseable `from`
fails its run.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.household import service as household_service
from finpanel.modules.investments import fx, instruments, prices, sectors, valuation
from finpanel.modules.investments.logos import service as logos
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.investments.pricing.service import Pricing
from finpanel.modules.jobs import service as jobs_service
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


def next_refresh_at(kind: str, now: datetime, *, behind: bool = False) -> datetime:
    """The first run after `now` that prices this kind: the next one when its quotes are
    `behind` (a slot was missed, `market_behind`), which makes it up."""
    at = now.astimezone(UTC).replace(minute=RUN_MINUTE, second=0, microsecond=0)
    if at <= now:
        at += timedelta(hours=1)
    # Crypto is the next run; a market kind at most a weekend away.
    while not behind and not refreshes(kind, at):
        at += timedelta(hours=1)
    return at


def last_refresh_at(kind: str, now: datetime) -> datetime:
    """The latest slot at or before `now` that prices this kind."""
    at = now.astimezone(UTC).replace(minute=RUN_MINUTE, second=0, microsecond=0)
    if at > now:
        at -= timedelta(hours=1)
    while not refreshes(kind, at):
        at -= timedelta(hours=1)
    return at


async def market_behind(session: AsyncSession, household_id: uuid.UUID, now: datetime) -> bool:
    """Whether the household's stocks, ETFs and funds missed their last slot (the host slept
    through it): their newest quote was fetched before it. With none at all, nothing is
    behind: a new listing is priced when it is added, then at the slots."""
    newest = await prices.newest_fetch(session, household_id, exclude_kind="crypto")
    return newest is not None and newest < last_refresh_at("stock", now)


def _last_fx_slot(now: datetime) -> datetime:
    at = now.astimezone(UTC).replace(hour=FX_DAILY_HOUR, minute=RUN_MINUTE, second=0, microsecond=0)
    return at if at <= now else at - timedelta(days=1)


@dataclass(frozen=True)
class _Fx:
    rows: int = 0
    failed: bool = False


async def _refresh_fx(ctx: JobContext, now: datetime) -> _Fx:
    """The ECB's rates: caught up at any hour while their newest day is more than three days
    old (none yet, or a worker that was down, or ECB fetches that failed), then the daily file
    at 16:10 UTC. A gap the catch-up fills queues the snapshots' recompute from its first
    day: those days were valued without the listings the rates convert."""
    async with ctx.session_factory() as session:
        stale = fx.is_stale(await fx.newest_day(session), now.date())
        if not stale and now.hour != FX_DAILY_HOUR:
            # The 16:10 run was missed (the host slept): fetch the daily file now.
            fetched = await fx.newest_fetch(session)
            if fetched is None or fetched >= _last_fx_slot(now):
                return _Fx()
        try:
            if stale:
                caught = await fx.catch_up(session, now.date())
                written = caught.written
                if caught.gap_from is not None:
                    await valuation.queue_from(session, caught.gap_from)
            else:
                written = await fx.refresh_rates(session, full=False)
            await session.commit()
        except fx.FxUnavailable as exc:
            # The message carries a status code at most, never a body (`fx.EcbSource._get`).
            log.warning("ecb rates unavailable", extra={"cause": str(exc)})
            return _Fx(failed=True)
        return _Fx(rows=written)


def _forced_for(payload: dict[str, Any]) -> uuid.UUID | None:
    """The household a Refresh prices click asked for; None for the hourly run."""
    if "household_id" not in payload:
        return None
    try:
        return uuid.UUID(str(payload["household_id"]))
    except ValueError:
        # Only finpanel queues these: a bad one is a bug or tampering, and the run fails.
        raise ValueError("price refresh: household_id is not an id") from None


async def refresh_prices(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    now = _now()
    only = _forced_for(payload)
    force = only is not None and payload.get("force") is True
    # None: every kind. Off market hours only the kinds that trade round the clock, unless a
    # person asked for the prices now or the household's last market slot was missed.
    market = force or refreshes("stock", now)
    rates = await _refresh_fx(ctx, now)

    refreshed = failed = unpriced = 0
    async with _pricing(ctx) as pricing, ctx.session_factory() as session:
        households = await _households(session)
        if only is not None:
            households = [h for h in households if h == only]
        for household_id in households:
            due = market or await market_behind(session, household_id, now)
            kinds = None if due else {"crypto"}
            result = await prices.refresh(session, pricing, household_id, kinds=kinds)
            # The rows are written after the requests, in their own short commit.
            await session.commit()
            refreshed += result.refreshed
            failed += result.failed
            unpriced += result.unpriced
    out: dict[str, Any] = {
        "status": "ok",
        "refreshed": refreshed,
        "failed": failed,
        "unpriced": unpriced,
        "fx_rows": rates.rows,
    }
    if rates.failed:
        out["fx_failed"] = True
    return out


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


def _daily(payload: dict[str, Any]) -> bool:
    return "from" not in payload and not payload.get("backfill")


def _refreezes(payload: dict[str, Any]) -> bool:
    return payload.get("refreeze", True) is not False


async def _owed(session: AsyncSession, today: date) -> tuple[date | None, date | None]:
    """What failed recomputes still owe: the earliest day to rewrite the snapshots from, and
    the earliest day to freeze closed months again from (only recomputes that refreeze owe
    that). Counting only those that failed after the last successful daily run and that no
    later successful recompute from as early (or earlier), refreezing as much, has covered."""
    owed: list[tuple[date, bool]] = []
    for run in await jobs_service.finished_runs_of(session, SNAPSHOT_JOB):
        if run.status == "success" and _daily(run.payload):
            owed = []
            continue
        if "from" not in run.payload:
            continue
        start = _from(run.payload, today)
        if start is None:
            continue
        refreeze = _refreezes(run.payload)
        if run.status == "success":
            owed = [(day, f) for day, f in owed if day < start or (f and not refreeze)]
        else:
            owed.append((start, refreeze))
    return (
        min((day for day, _ in owed), default=None),
        min((day for day, f in owed if f), default=None),
    )


async def _failed_from(session: AsyncSession, today: date) -> date | None:
    """The earliest day a failed recompute should have rewritten from (`_owed`)."""
    return (await _owed(session, today))[0]


@dataclass
class _Written:
    snapshots: int = 0
    history_failed: int = 0


async def _recompute(ctx: JobContext, start: date, today: date, *, refreeze: bool) -> _Written:
    out = _Written()
    async with _pricing(ctx) as pricing, ctx.session_factory() as session:
        for household_id in await _households(session):
            # A backdated entry may be in a listing whose closes don't go back that far.
            out.history_failed += await valuation.load_history(
                session, pricing, household_id, start, today
            )
            await session.commit()
            out.snapshots += await valuation.write_snapshots(session, household_id, start, today)
            if refreeze:
                await valuation.refreeze_from(session, household_id, start)
            await session.commit()
    return out


async def snapshot(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    today = valuation.today()
    out = _Written()
    if payload.get("backfill"):
        async with _pricing(ctx) as pricing, ctx.session_factory() as session:
            for household_id in await _households(session):
                filled = await valuation.backfill(session, pricing, household_id)
                out.snapshots += filled.written
                out.history_failed += filled.history_failed
                await session.commit()
        return _result(out)
    if "from" in payload:
        start = _from(payload, today)
        if start is None:
            # Only finpanel queues these: a bad one is a bug or tampering. The run fails so it
            # shows; it recomputes nothing, and the next daily run still writes the day.
            raise ValueError("snapshot recompute: from is not a date")
        return _result(await _recompute(ctx, start, today, refreeze=_refreezes(payload)))
    async with ctx.session_factory() as session:
        owed, refreeze_owed = await _owed(session, today)
    if owed is None:
        async with ctx.session_factory() as session:
            for household_id in await _households(session):
                start = await _catch_up_from(session, household_id, today)
                out.snapshots += await valuation.write_snapshots(
                    session, household_id, start, today
                )
                await _prune(session, household_id)
                await session.commit()
        await _fetch_logos(ctx)
        await _fetch_sectors(ctx)
        return _result(out)
    # A recompute failed since: redo it from its day (or the catch-up's, if earlier).
    async with _pricing(ctx) as pricing, ctx.session_factory() as session:
        for household_id in await _households(session):
            start = min(owed, await _catch_up_from(session, household_id, today))
            out.history_failed += await valuation.load_history(
                session, pricing, household_id, start, today
            )
            await session.commit()
            out.snapshots += await valuation.write_snapshots(session, household_id, start, today)
            # What the failed recomputes owed, not the catch-up's own day; none for those that
            # never refreeze (Ruling 56).
            if refreeze_owed is not None:
                await valuation.refreeze_from(session, household_id, refreeze_owed)
            await _prune(session, household_id)
            await session.commit()
    await _fetch_logos(ctx)
    await _fetch_sectors(ctx)
    return {**_result(out), "redone_from": owed.isoformat()}


async def _fetch_logos(ctx: JobContext) -> None:
    """The daily run's last step: the logos the listings are still without. A logo is
    decoration: whatever goes wrong here is logged and never fails the run, whose snapshots
    are already committed."""
    try:
        async with ctx.session_factory() as session:
            settings = SettingsService(session, ctx.data_keys)
            if not await logos.enabled(settings):
                return
            async with await logos.FACTORY(settings) as sources:
                for household_id in await _households(session):
                    got = await logos.fetch_missing(session, sources, household_id)
                    if got.found or got.none or got.failed:
                        log.info(
                            "logos fetched",
                            extra={"found": got.found, "none": got.none, "failed": got.failed},
                        )
    except Exception as exc:  # never the snapshots' failure
        log.warning("logos not fetched", extra={"error": type(exc).__name__})


async def fetch_logos(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    """The logo of the listing just added (`{"instrument_id": ...}`), or of every listing still
    without one. A source that doesn't answer is a count in the result, asked again by the next
    daily run; a bug fails the run, so it shows."""
    only: uuid.UUID | None = None
    if "instrument_id" in payload:
        try:
            only = uuid.UUID(str(payload["instrument_id"]))
        except ValueError:
            # Only finpanel queues these: a bad one is a bug or tampering, and the run fails.
            raise ValueError("logo fetch: instrument_id is not an id") from None
    async with ctx.session_factory() as session:
        settings = SettingsService(session, ctx.data_keys)
        if not await logos.enabled(settings):
            return {"status": "ok", "off": True}
        got = logos.Fetched()
        async with await logos.FACTORY(settings) as sources:
            for household_id in await _households(session):
                one = await logos.fetch_missing(session, sources, household_id, only=only)
                got.found += one.found
                got.none += one.none
                got.failed += one.failed
    return {"status": "ok", "found": got.found, "none": got.none, "failed": got.failed}


async def _fetch_sectors(ctx: JobContext) -> None:
    """The daily run's very last step: the sectors of the listings with none kept (a lookup
    Yahoo didn't answer, a listing from before sectors). Never the snapshots' failure."""
    try:
        async with ctx.session_factory() as session:
            if not await sectors.enabled(SettingsService(session, ctx.data_keys)):
                return
            async with _pricing(ctx) as pricing:
                for household_id in await _households(session):
                    got = await sectors.fetch(session, pricing, household_id, missing_only=True)
                    if got.limited:
                        break  # Yahoo said too many: ask nothing more today
    except Exception as exc:  # never the snapshots' failure
        log.warning("sectors not fetched", extra={"error": type(exc).__name__})


async def fetch_sectors(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    """The sectors of the listing just added (`{"instrument_id": ...}`) and of every other
    listing with none kept, or of every listing due (the monthly run, Run now). A lookup Yahoo
    didn't answer is a count in the result; a bug fails the run, so it shows."""
    only: uuid.UUID | None = None
    if "instrument_id" in payload:
        try:
            only = uuid.UUID(str(payload["instrument_id"]))
        except ValueError:
            # Only finpanel queues these: a bad one is a bug or tampering, and the run fails.
            raise ValueError("sector lookup: instrument_id is not an id") from None
    async with ctx.session_factory() as session:
        if not await sectors.enabled(SettingsService(session, ctx.data_keys)):
            return {"status": "ok", "off": True}
        got = sectors.Fetched()
        async with _pricing(ctx) as pricing:
            for household_id in await _households(session):
                one = await sectors.fetch(
                    session, pricing, household_id, named=only, missing_only=only is not None
                )
                got.found += one.found
                got.none += one.none
                got.failed += one.failed
                if one.limited:
                    break
    return {"status": "ok", "found": got.found, "none": got.none, "failed": got.failed}


async def _never(settings: SettingsService) -> dict[str, Any] | None:
    """`investments.logos` has no slot of its own: it runs when queued."""
    return None


def _result(out: _Written) -> dict[str, Any]:
    """`history_failed` counts listings whose closes couldn't be had: those days are valued
    without them."""
    return {"status": "ok", "written": out.snapshots, "history_failed": out.history_failed}


# A listing picked and never bought is kept this long: a Trade may still be open.
UNUSED_KEPT = timedelta(days=1)


async def _prune(session: AsyncSession, household_id: uuid.UUID) -> None:
    pruned = await instruments.prune_unused(session, household_id, _now() - UNUSED_KEPT)
    if pruned:
        log.info("unused instruments removed", extra={"count": pruned})


async def _catch_up_from(session: AsyncSession, household_id: uuid.UUID, today: date) -> date:
    """From the last day written: a missed run, or an entry recorded after it."""
    last = await valuation.last_snapshot_day(session, household_id)
    if last is None:
        return today
    return max(min(last, today), today - timedelta(days=valuation.MAX_DAYS))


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
    if logos.JOB_NAME not in known:
        job_registry.register(
            JobDescriptor(
                logos.JOB_NAME,
                fetch_logos,
                description="Fetch the logos of listings just added",
                schedule=_never,
            )
        )
    if sectors.JOB_NAME not in known:
        job_registry.register(
            JobDescriptor(
                sectors.JOB_NAME,
                fetch_sectors,
                {"trigger": "cron", "day": 1, "hour": 5, "minute": 40},
                "Look up the sectors of the listings held",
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
