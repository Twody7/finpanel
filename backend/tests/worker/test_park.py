from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core import restore_gate
from finpanel.core.config import Settings
from finpanel.core.registry import JobDescriptor, JobRegistry
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.jobs.service import enqueue
from finpanel.worker.__main__ import park
from finpanel.worker.runner import (
    JobContext,
    build_scheduler,
    enqueue_due,
    poll_queued,
    run_scheduled,
    watch_restore,
)


def _ctx(app: FastAPI, data_dir: Path) -> JobContext:
    settings = app.state.settings.model_copy(update={"data_dir": data_dir})
    return JobContext(app.state.session_factory, settings, app.state.data_keys)


async def _status(app: FastAPI, name: str) -> list[str]:
    async with app.state.session_factory() as s:
        q = (
            select(JobRun.status)
            .where(JobRun.job_name == name)
            .order_by(JobRun.created_at, JobRun.id)
        )
        return list((await s.execute(q)).scalars())


async def test_nothing_queued_is_claimed_while_a_restore_waits(
    app: FastAPI, tmp_path: Path
) -> None:
    ctx = _ctx(app, tmp_path)
    async with ctx.session_factory() as s:
        await enqueue(s, "maintenance.prune_sessions")
        await s.commit()
    restore_gate.raise_flag(tmp_path)
    assert await poll_queued(ctx) == 0
    assert (await _status(app, "maintenance.prune_sessions"))[-1] == "queued"
    restore_gate.lower_flag(tmp_path)
    assert await poll_queued(ctx) == 1


async def test_a_scheduled_job_is_skipped_while_a_restore_waits(
    app: FastAPI, tmp_path: Path
) -> None:
    reg = JobRegistry()
    ran: list[int] = []

    async def job(_: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
        ran.append(1)
        return {}

    reg.register(JobDescriptor("t.fixed", job, {"trigger": "interval", "hours": 1}))
    ctx = _ctx(app, tmp_path)
    restore_gate.raise_flag(tmp_path)
    assert await run_scheduled(ctx, "t.fixed", registry=reg) is None and ran == []
    restore_gate.lower_flag(tmp_path)
    run = await run_scheduled(ctx, "t.fixed", registry=reg)
    assert run is not None and run.status == "success" and ran == [1]


async def test_the_worker_parks_only_after_the_job_in_hand_finishes(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    """Review Focus 1: a restore asked for mid-sync waits for the sync, never cuts it off."""
    reg = JobRegistry()
    started, release = asyncio.Event(), asyncio.Event()

    async def slow(_: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
        started.set()
        await release.wait()
        return {"done": True}

    reg.register(JobDescriptor("t.slow", slow, {"trigger": "interval", "hours": 1}))
    ctx = _ctx(app, tmp_path)
    async with ctx.session_factory() as s:
        await enqueue(s, "t.slow", registry=reg)
        await enqueue(s, "t.slow", registry=reg)
        await s.commit()
    task = asyncio.create_task(poll_queued(ctx, registry=reg))
    await started.wait()
    restore_gate.raise_flag(tmp_path)
    stop = asyncio.Event()
    await watch_restore(ctx, stop)
    assert not stop.is_set() and ctx.busy == 1
    release.set()
    assert await task == 1  # the second queued run waits for after the restore
    await watch_restore(ctx, stop)
    assert stop.is_set() and ctx.busy == 0
    assert await _status(app, "t.slow") == ["success", "queued"]


async def test_no_run_is_queued_while_a_restore_waits(
    household: Household, app: FastAPI, tmp_path: Path
) -> None:
    async def due(_svc: Any) -> dict[str, Any]:
        return {"trigger": "cron", "hour": 0, "minute": 0}

    async def noop(_: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
        return {}

    reg = JobRegistry()
    reg.register(JobDescriptor("t.due", noop, schedule=due))
    ctx = _ctx(app, tmp_path)
    ctx.started_at = ctx.started_at.replace(year=2000)
    restore_gate.raise_flag(tmp_path)
    assert await enqueue_due(ctx, registry=reg) == []
    restore_gate.lower_flag(tmp_path)
    assert await enqueue_due(ctx, registry=reg) == ["t.due"]


async def test_park_answers_while_the_flag_is_up_and_returns_once_it_is_down(
    tmp_path: Path,
) -> None:
    settings = Settings.model_construct(data_dir=tmp_path)
    restore_gate.raise_flag(tmp_path)
    task = asyncio.create_task(park(settings, poll=0.01))
    # Waits for the acknowledgement rather than a fixed time: a loaded runner may be slow.
    assert await restore_gate.wait_for_ack(tmp_path, timeout=5.0, poll=0.01)
    assert not task.done()
    restore_gate.lower_flag(tmp_path)
    await asyncio.wait_for(task, 1)


def test_the_scheduler_watches_for_a_restore_only_when_asked(app: FastAPI, tmp_path: Path) -> None:
    ctx = _ctx(app, tmp_path)
    reg = JobRegistry()
    assert "_watch_restore" not in {j.id for j in build_scheduler(ctx, registry=reg).get_jobs()}
    watched = build_scheduler(ctx, registry=reg, stop=asyncio.Event())
    assert "_watch_restore" in {j.id for j in watched.get_jobs()}
