from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.db import get_session
from finpanel.core.deps import current_user, require_csrf
from finpanel.core.registry import job_registry
from finpanel.modules.auth.models import User
from finpanel.modules.jobs import service
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.jobs.schemas import JobOut, JobRunOut

router = APIRouter(prefix="/jobs", tags=["jobs"])


def _run(r: JobRun) -> JobRunOut:
    return JobRunOut(
        id=r.id,
        job_name=r.job_name,
        status=r.status,
        created_at=r.created_at,
        started_at=r.started_at,
        finished_at=r.finished_at,
        error=r.error,
        metadata=r.metadata_,
        payload=r.payload,
    )


@router.get("", response_model=list[JobOut])
async def list_jobs(
    _: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[JobOut]:
    out = []
    for d in job_registry.all():
        last = await service.last_run(db, d.name)
        active = await service.active_run(db, d.name)
        out.append(
            JobOut(
                name=d.name,
                description=d.description,
                trigger=d.trigger,
                last_run=_run(last) if last else None,
                active_run=_run(active) if active else None,
            )
        )
    return out


@router.get("/runs/{run_id}", response_model=JobRunOut)
async def get_run(
    run_id: uuid.UUID, _: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> JobRunOut:
    # Registered ahead of "/{name}/runs" below: both are two path segments after "/jobs", so
    # a job literally named "runs" would otherwise make "/jobs/runs/runs" ambiguous between
    # them. This one is more specific (it has its own literal segment) and should win.
    return _run(await service.get_run(db, run_id))


@router.get("/{name}/runs", response_model=list[JobRunOut])
async def runs(
    name: str, _: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> list[JobRunOut]:
    return [_run(r) for r in await service.list_runs(db, name)]


@router.post(
    "/{name}/run",
    response_model=JobRunOut,
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(require_csrf)],
)
async def run_now(
    name: str, _: User = Depends(current_user), db: AsyncSession = Depends(get_session)
) -> JobRunOut:
    run = await service.enqueue(db, name)
    await db.commit()
    return _run(run)
