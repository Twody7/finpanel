from datetime import UTC, datetime, timedelta

from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.registry import JobDescriptor, JobRegistry
from finpanel.modules.auth.models import Session, User
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.jobs.service import enqueue
from finpanel.worker.runner import JobContext, poll_queued, run_job


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def test_run_job_records_success_and_failure(app: FastAPI) -> None:
    reg = JobRegistry()

    async def ok(_: JobContext) -> dict[str, int]:
        return {"n": 1}

    async def boom(_: JobContext) -> dict[str, int]:
        raise RuntimeError("secret=abc password=hunter2")

    reg.register(JobDescriptor("t.ok", ok, {"trigger": "interval", "hours": 1}))
    reg.register(JobDescriptor("t.boom", boom, {"trigger": "interval", "hours": 1}))
    ctx = _ctx(app)
    good = await run_job(ctx, "t.ok", registry=reg)
    assert good.status == "success" and good.metadata_ == {"n": 1} and good.finished_at is not None
    bad = await run_job(ctx, "t.boom", registry=reg)
    assert bad.status == "failed" and bad.error is not None
    assert "hunter2" not in bad.error and "abc" not in bad.error and "RuntimeError" in bad.error


async def test_poll_executes_queued_runs(app: FastAPI) -> None:
    ctx = _ctx(app)
    async with ctx.session_factory() as s:
        await enqueue(s, "maintenance.prune_sessions")
        await s.commit()
    assert await poll_queued(ctx) == 1
    async with ctx.session_factory() as s:
        q = select(JobRun).where(JobRun.job_name == "maintenance.prune_sessions")
        runs = (await s.execute(q)).scalars().all()
        assert runs and runs[-1].status == "success"


async def test_prune_sessions_removes_expired(app: FastAPI, user: User) -> None:
    ctx = _ctx(app)
    async with ctx.session_factory() as s:
        old = datetime.now(UTC) - timedelta(days=2)
        s.add(
            Session(
                user_id=user.id,
                token_hash="x" * 64,
                csrf_token="c",
                expires_at=old,
                idle_expires_at=old,
                last_seen_at=old,
            )
        )
        await s.commit()
    run = await run_job(ctx, "maintenance.prune_sessions")
    assert run.status == "success" and run.metadata_["deleted_sessions"] >= 1
