from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import NotFound
from finpanel.core.registry import JobRegistry, job_registry
from finpanel.modules.jobs.models import JobRun


def _ensure_registered(job_name: str, registry: JobRegistry) -> None:
    try:
        registry.get(job_name)
    except KeyError:
        raise NotFound("Unknown job") from None


async def enqueue(
    session: AsyncSession,
    job_name: str,
    payload: dict[str, Any] | None = None,
    registry: JobRegistry = job_registry,
) -> JobRun:
    _ensure_registered(job_name, registry)
    run = JobRun(job_name=job_name, status="queued", payload=payload or {})
    session.add(run)
    await session.flush()
    return run


async def list_runs(session: AsyncSession, job_name: str, limit: int = 20) -> list[JobRun]:
    _ensure_registered(job_name, job_registry)
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name)
        .order_by(JobRun.created_at.desc())
        .limit(limit)
    )
    return list((await session.execute(q)).scalars())


async def get_run(session: AsyncSession, run_id: uuid.UUID) -> JobRun:
    """A single run by id, for polling a specific enqueued run rather than its job's history."""
    run = await session.get(JobRun, run_id)
    if run is None:
        raise NotFound("Unknown job run")
    return run


ACTIVE = ("queued", "running")


async def last_run(session: AsyncSession, job_name: str) -> JobRun | None:
    """The job's last finished run; one still queued or running is its `active_run`."""
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.status.not_in(ACTIVE))
        .order_by(JobRun.created_at.desc())
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()


async def active_run(session: AsyncSession, job_name: str) -> JobRun | None:
    """The run in progress, else the next one waiting; None when the job is idle."""
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.status.in_(ACTIVE))
        .order_by((JobRun.status == "running").desc(), JobRun.created_at, JobRun.id)
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()
