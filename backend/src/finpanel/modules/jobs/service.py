from __future__ import annotations

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import cast, func, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.errors import NotFound
from finpanel.core.registry import JobRegistry, job_registry
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.jobs.schemas import JobRunOut


def _ensure_registered(job_name: str, registry: JobRegistry) -> None:
    try:
        registry.get(job_name)
    except KeyError:
        raise NotFound("Unknown job") from None


def run_out(run: JobRun) -> JobRunOut:
    """A run as the API shows it, for other modules' routes that enqueue one."""
    return JobRunOut(
        id=run.id,
        job_name=run.job_name,
        status=run.status,
        created_at=run.created_at,
        started_at=run.started_at,
        finished_at=run.finished_at,
        error=run.error,
        metadata=run.metadata_,
        payload=run.payload,
    )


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


async def enqueue_once(
    session: AsyncSession, job_name: str, registry: JobRegistry = job_registry
) -> JobRun:
    """Run now: the job's whole run (`{}` payload) already queued or running, else a new one.
    A run for one target (`{"account_id": ...}`) is not the whole job and never answers it.
    A transaction-scoped advisory lock on the job's name makes two clicks at once queue one."""
    _ensure_registered(job_name, registry)
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext("jobs.run_now:" + job_name)))
    )
    existing = await active_whole_run(session, job_name, registry)
    return existing if existing is not None else await enqueue(session, job_name, None, registry)


async def active_whole_run(
    session: AsyncSession, job_name: str, registry: JobRegistry = job_registry
) -> JobRun | None:
    """The job's whole run (`{}` payload) queued or running, the running one first; None
    when there is none. A run for one target is not the whole job."""
    _ensure_registered(job_name, registry)
    q = (
        select(JobRun)
        .where(
            JobRun.job_name == job_name,
            JobRun.status.in_(("queued", "running")),
            JobRun.payload == cast({}, JSONB),
        )
        .order_by((JobRun.status == "running").desc(), JobRun.created_at, JobRun.id)
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()


async def active_runs_by(
    session: AsyncSession, job_name: str, key: str, registry: JobRegistry = job_registry
) -> dict[str, JobRun]:
    """A job's queued or running runs, by the value of one payload key (runs without it are
    left out). The oldest wins when two share a value."""
    _ensure_registered(job_name, registry)
    q = (
        select(JobRun)
        .where(
            JobRun.job_name == job_name,
            JobRun.status.in_(("queued", "running")),
            JobRun.payload.has_key(key),
        )
        .order_by(JobRun.created_at.desc(), JobRun.id.desc())
    )
    return {str(run.payload[key]): run for run in (await session.execute(q)).scalars()}


async def latest_run_by(
    session: AsyncSession,
    job_name: str,
    key: str,
    value: str,
    registry: JobRegistry = job_registry,
) -> JobRun | None:
    """A job's newest run, in any state, whose payload has `key` set to `value`."""
    _ensure_registered(job_name, registry)
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.payload[key].astext == value)
        .order_by(JobRun.created_at.desc(), JobRun.id.desc())
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()


async def queued_runs_held(
    session: AsyncSession, job_name: str, registry: JobRegistry = job_registry
) -> list[JobRun]:
    """A job's runs still waiting in the queue, oldest first, locked until this transaction
    ends. The worker claims a run with SKIP LOCKED, so none of these can start before what
    this transaction adds for it is committed: work a waiting run will pick up is not lost to
    a run that started a moment too early."""
    _ensure_registered(job_name, registry)
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.status == "queued")
        .order_by(JobRun.created_at, JobRun.id)
        .with_for_update()
    )
    return list((await session.execute(q)).scalars())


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


async def latest_run(session: AsyncSession, job_name: str) -> JobRun | None:
    """The job's newest run in any state: queued, running or finished."""
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name)
        .order_by(JobRun.created_at.desc(), JobRun.id.desc())
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()


async def last_success(session: AsyncSession, job_name: str) -> JobRun | None:
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.status == "success")
        .order_by(JobRun.finished_at.desc())
        .limit(1)
    )
    return (await session.execute(q)).scalar_one_or_none()


async def first_run_at(session: AsyncSession, job_name: str) -> datetime | None:
    """When the job's oldest kept run was queued (runs older than 90 days are pruned)."""
    q = select(func.min(JobRun.created_at)).where(JobRun.job_name == job_name)
    return (await session.execute(q)).scalar_one_or_none()


async def finished_runs(
    session: AsyncSession, job_names: Sequence[str], limit: int = 20
) -> list[JobRun]:
    """These jobs' newest finished runs, newest first: what a module reads its results from."""
    q = (
        select(JobRun)
        .where(JobRun.job_name.in_(job_names), JobRun.status.not_in(ACTIVE))
        .order_by(JobRun.finished_at.desc().nulls_last(), JobRun.created_at.desc())
        .limit(limit)
    )
    return list((await session.execute(q)).scalars())


async def finished_runs_of(session: AsyncSession, job_name: str) -> list[JobRun]:
    """One job's finished runs (kept for 90 days), oldest first, with their payloads: for a
    job that works out from its own history what is still to redo."""
    _ensure_registered(job_name, job_registry)
    q = (
        select(JobRun)
        .where(JobRun.job_name == job_name, JobRun.status.not_in(ACTIVE))
        .order_by(JobRun.created_at, JobRun.id)
    )
    return list((await session.execute(q)).scalars())
