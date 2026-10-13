from __future__ import annotations

import logging
import traceback
from dataclasses import dataclass, field
from datetime import UTC, datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from finpanel.core.config import Settings
from finpanel.core.logging import redact_text
from finpanel.core.registry import JobRegistry, job_registry
from finpanel.core.schedule import latest_slot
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
        tb = "".join(traceback.format_exception_only(type(exc), exc)).strip()
        status, error, meta = "failed", redact_text(tb), {}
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
    while True:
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
    that was down at 03:00 makes up for it once when it is back, not once per missed day.
    The queued run then goes through `poll_queued`, exactly like Run now.
    """
    now = now or datetime.now(UTC)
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
                since = last.created_at if last is not None else ctx.started_at
                if latest_slot(trigger, now) <= since:
                    continue
                await jobs_service.enqueue(s, desc.name, registry=registry)
                await s.commit()
                queued.append(desc.name)
        except Exception:  # noqa: BLE001 - one broken schedule must not stop the others
            log.exception("could not check a job's schedule", extra={"job": desc.name})
    return queued


def build_scheduler(ctx: JobContext, registry: JobRegistry = job_registry) -> AsyncIOScheduler:
    sched = AsyncIOScheduler(timezone="UTC")
    for desc in registry.all():
        if desc.schedule is not None:
            continue  # queued by _enqueue_due below, at the slots its settings give
        sched.add_job(
            run_job,
            args=[ctx, desc.name, None, registry],
            id=desc.name,
            name=desc.description or desc.name,
            coalesce=True,
            max_instances=1,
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
        coalesce=True,
        max_instances=1,
    )
    return sched
