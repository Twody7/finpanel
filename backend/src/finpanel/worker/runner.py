from __future__ import annotations

import logging
import traceback
from dataclasses import dataclass
from datetime import UTC, datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from finpanel.core.config import Settings
from finpanel.core.logging import redact_text
from finpanel.core.registry import JobRegistry, job_registry
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import DataKeyProvider

log = logging.getLogger("finpanel.worker")


@dataclass
class JobContext:
    session_factory: async_sessionmaker[AsyncSession]
    settings: Settings
    data_keys: DataKeyProvider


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


async def poll_queued(ctx: JobContext) -> int:
    async with ctx.session_factory() as s:
        queued = list(
            (
                await s.execute(
                    select(JobRun).where(JobRun.status == "queued").order_by(JobRun.created_at)
                )
            ).scalars()
        )
        for run in queued:
            run.status = "running"
        await s.commit()
    for run in queued:
        await run_job(ctx, run.job_name, run)
    return len(queued)


def build_scheduler(ctx: JobContext) -> AsyncIOScheduler:
    sched = AsyncIOScheduler(timezone="UTC")
    for desc in job_registry.all():
        sched.add_job(
            run_job,
            args=[ctx, desc.name],
            id=desc.name,
            name=desc.description,
            coalesce=True,
            max_instances=1,
            **desc.trigger,
        )
    sched.add_job(
        poll_queued,
        args=[ctx],
        id="_poll_queued",
        trigger="interval",
        seconds=10,
        coalesce=True,
        max_instances=1,
    )
    return sched
