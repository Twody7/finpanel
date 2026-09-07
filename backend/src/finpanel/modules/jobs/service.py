from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import NotFound
from finpanel.core.registry import job_registry
from finpanel.modules.jobs.models import JobRun


def _ensure_registered(job_name: str) -> None:
    try:
        job_registry.get(job_name)
    except KeyError:
        raise NotFound("Unknown job") from None


async def enqueue(session: AsyncSession, job_name: str) -> JobRun:
    _ensure_registered(job_name)
    run = JobRun(job_name=job_name, status="queued")
    session.add(run)
    await session.flush()
    return run


async def list_runs(session: AsyncSession, job_name: str, limit: int = 20) -> list[JobRun]:
    _ensure_registered(job_name)
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name)
        .order_by(JobRun.created_at.desc())
        .limit(limit)
    )
    return list((await session.execute(q)).scalars())


async def last_run(session: AsyncSession, job_name: str) -> JobRun | None:
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.status != "queued")
        .order_by(JobRun.created_at.desc())
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()
