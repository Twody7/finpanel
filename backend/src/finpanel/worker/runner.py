from __future__ import annotations

import asyncio
import logging
import traceback
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from finpanel.core import restore_gate
from finpanel.core.config import Settings
from finpanel.core.logging import redact_text
from finpanel.core.registry import JobRegistry, job_registry
from finpanel.core.schedule import NEVER, latest_slot
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import DataKeyProvider, SettingsService

log = logging.getLogger("finpanel.worker")


@dataclass
class JobContext:
    session_factory: async_sessionmaker[AsyncSession]
    settings: Settings
    data_keys: DataKeyProvider
    # When this worker started: a settings-driven job that has never run waits for its first
    # slot after this, so a fresh install or an upgrade doesn't run it on the spot.
    started_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    # Work in hand (a poll of the queue, a scheduled run, a schedule check). A restore's park
    # waits for zero: APScheduler's asyncio executor cancels running jobs on shutdown, so the
    # worker must not stop with any in hand.
    busy: int = 0


@contextmanager
def _working(ctx: JobContext) -> Iterator[None]:
    ctx.busy += 1
    try:
        yield
    finally:
        ctx.busy -= 1


def _restore_waiting(ctx: JobContext) -> bool:
    return restore_gate.is_raised(ctx.settings.data_dir)


def _recorded_error(exc: Exception) -> str:
    """What a failed run says on the Jobs tab. A database error's own text carries the
    statement, its bound values, the row PostgreSQL quotes and the database's host: it says
    only its type, and the detail stays in the worker's log (redacted)."""
    if isinstance(exc, SQLAlchemyError):
        return f"{type(exc).__name__}: a database error stopped this run (details in the log)"
    return redact_text("".join(traceback.format_exception_only(type(exc), exc)).strip())


async def run_job(
    ctx: JobContext, name: str, run: JobRun | None = None, registry: JobRegistry = job_registry
) -> JobRun:
    desc = registry.get(name)
    async with ctx.session_factory() as s:
        if run is None:
            run = JobRun(job_name=name)
            s.add(run)
        else:
            run = await s.merge(run)
        run.status, run.started_at = "running", datetime.now(UTC)
        await s.commit()
        run_id, payload = run.id, dict(run.payload)
    try:
        result = await desc.func(ctx, payload)
        status, error, meta = "success", None, result
    except Exception as exc:  # noqa: BLE001 - every failure must be recorded, never crash the worker
        status, error, meta = "failed", _recorded_error(exc), {}
        log.exception("job failed", extra={"job": name})
    async with ctx.session_factory() as s:
        row = await s.get(JobRun, run_id)
        assert row is not None
        row.status, row.error, row.metadata_ = status, error, meta
        row.finished_at = datetime.now(UTC)
        await s.commit()
        await s.refresh(row)
        return row


async def poll_queued(ctx: JobContext, registry: JobRegistry = job_registry) -> int:
    """Runs the queued rows oldest first, claiming each only as it starts.

    A run waiting its turn stays "queued", so the Jobs tab never shows it as running. The
    scheduler gives this job one instance at a time; SKIP LOCKED keeps a second worker from
    claiming the same row all the same.
    """
    done = 0
    with _working(ctx):
        while True:
            # A restore is waiting to replace the database: claim nothing more. The run in
            # hand (if any) has finished by the time this loop comes round again.
            if _restore_waiting(ctx):
                return done
            async with ctx.session_factory() as s:
                q = (
                    select(JobRun)
                    .where(JobRun.status == "queued")
                    .order_by(JobRun.created_at, JobRun.id)
                    .limit(1)
                    .with_for_update(skip_locked=True)
                )
                run = (await s.execute(q)).scalar_one_or_none()
                if run is None:
                    return done
                run.status = "running"
                await s.commit()
            await run_job(ctx, run.job_name, run, registry=registry)
            done += 1


async def run_scheduled(
    ctx: JobContext, name: str, registry: JobRegistry = job_registry
) -> JobRun | None:
    """What the scheduler runs for a job with a fixed trigger: `run_job`, unless a restore is
    waiting. Then the slot passes with no run, as it would with the worker stopped."""
    if _restore_waiting(ctx):
        return None
    with _working(ctx):
        return await run_job(ctx, name, None, registry)


async def watch_restore(ctx: JobContext, stop: asyncio.Event) -> None:
    """Every 2 seconds: once a restore has raised its flag and nothing is in hand, stop. The
    worker then closes its connections, acknowledges and exits (`worker.__main__`).

    No await between the check and `stop.set()`: every job checks the flag before it takes
    work and counts itself in `busy` in the same step, so nothing can start in between."""
    if _restore_waiting(ctx) and ctx.busy == 0:
        stop.set()


INTERRUPTED = "Interrupted: the worker stopped before this run finished."


async def fail_interrupted(ctx: JobContext) -> int:
    """Marks the runs a previous worker left "running" as failed; called before it starts.

    One worker runs the jobs, so on its start nothing can still be running: such a row was
    cut off by a restart or a crash, and would otherwise spin in the Jobs tab forever.
    """
    async with ctx.session_factory() as s:
        result = await s.execute(
            update(JobRun)
            .where(JobRun.status == "running")
            .values(status="failed", error=INTERRUPTED, finished_at=datetime.now(UTC))
        )
        await s.commit()
    return int(result.rowcount)  # type: ignore[attr-defined]


async def enqueue_due(
    ctx: JobContext, now: datetime | None = None, registry: JobRegistry = job_registry
) -> list[str]:
    """Queues each settings-driven job whose latest slot came after its newest run.

    One run per slot: a run queued, running or created after the slot covers it, so a worker
    that was down (or a host asleep) at 03:00 makes up for it once when it is back, not once
    per missed day.
    The queued run then goes through `poll_queued`, exactly like Run now.
    """
    if _restore_waiting(ctx):
        return []
    with _working(ctx):
        return await _enqueue_due(ctx, now or datetime.now(UTC), registry)


async def _enqueue_due(ctx: JobContext, now: datetime, registry: JobRegistry) -> list[str]:
    queued: list[str] = []
    for desc in registry.all():
        if desc.schedule is None:
            continue
        try:
            async with ctx.session_factory() as s:
                trigger = await desc.schedule(SettingsService(s, ctx.data_keys))
                if trigger is None:
                    continue
                last = await jobs_service.latest_run(s, desc.name)
                if last is not None and last.status in jobs_service.ACTIVE:
                    continue
                # A recurring slot waits for after this worker started; a one-off date that
                # passed while it was down (a Drive retry) is still due.
                one_off = trigger.get("trigger") == "date"
                since = (
                    last.created_at if last is not None else (NEVER if one_off else ctx.started_at)
                )
                if latest_slot(trigger, now) <= since:
                    continue
                await jobs_service.enqueue(s, desc.name, registry=registry)
                await s.commit()
                queued.append(desc.name)
        except Exception:  # noqa: BLE001 - one broken schedule must not stop the others
            log.exception("could not check a job's schedule", extra={"job": desc.name})
    return queued


# A slot the host slept through (a laptop, a NAS saving power) still runs when it wakes,
# however late, and once: `coalesce` folds every missed slot into one run. APScheduler's own
# default grace is 1 second, so it would log "was missed by" and skip it.
CATCH_UP: dict[str, Any] = {"coalesce": True, "misfire_grace_time": None}


def build_scheduler(
    ctx: JobContext, registry: JobRegistry = job_registry, stop: asyncio.Event | None = None
) -> AsyncIOScheduler:
    """With `stop`, also watches for a restore and sets it once the worker can park.

    Every slot job catches up on wake (`CATCH_UP`), and so does `enqueue_due`, which then
    queues the settings-driven slots missed meanwhile, once each. The two pollers keep the
    default grace: a missed tick of theirs is simply followed by the next, seconds later.
    """
    sched = AsyncIOScheduler(timezone="UTC")
    for desc in registry.all():
        if desc.schedule is not None:
            continue  # queued by _enqueue_due below, at the slots its settings give
        sched.add_job(
            run_scheduled,
            args=[ctx, desc.name, registry],
            id=desc.name,
            name=desc.description or desc.name,
            max_instances=1,
            **CATCH_UP,
            **desc.trigger,
        )
    sched.add_job(
        poll_queued,
        args=[ctx, registry],
        id="_poll_queued",
        trigger="interval",
        seconds=10,
        coalesce=True,
        max_instances=1,
    )
    sched.add_job(
        enqueue_due,
        args=[ctx, None, registry],
        id="_enqueue_due",
        trigger="interval",
        seconds=60,
        max_instances=1,
        **CATCH_UP,
    )
    if stop is not None:
        sched.add_job(
            watch_restore,
            args=[ctx, stop],
            id="_watch_restore",
            trigger="interval",
            seconds=2,
            coalesce=True,
            max_instances=1,
        )
    return sched
