import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import FastAPI
from sqlalchemy import select, update

from finpanel.core.registry import JobDescriptor, JobRegistry, ScheduleFunc
from finpanel.modules.auth.models import Session, User
from finpanel.modules.household.models import Household
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.jobs.service import enqueue
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import (
    JobContext,
    build_scheduler,
    enqueue_due,
    fail_interrupted,
    poll_queued,
    run_job,
)


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def test_run_job_records_success_and_failure(app: FastAPI) -> None:
    reg = JobRegistry()

    async def ok(_: JobContext, _payload: dict[str, Any]) -> dict[str, int]:
        return {"n": 1}

    async def boom(_: JobContext, _payload: dict[str, Any]) -> dict[str, int]:
        raise RuntimeError("secret=abc password=hunter2")

    reg.register(JobDescriptor("t.ok", ok, {"trigger": "interval", "hours": 1}))
    reg.register(JobDescriptor("t.boom", boom, {"trigger": "interval", "hours": 1}))
    ctx = _ctx(app)
    good = await run_job(ctx, "t.ok", registry=reg)
    assert good.status == "success" and good.metadata_ == {"n": 1} and good.finished_at is not None
    bad = await run_job(ctx, "t.boom", registry=reg)
    assert bad.status == "failed" and bad.error is not None
    assert "hunter2" not in bad.error and "abc" not in bad.error and "RuntimeError" in bad.error


async def test_a_database_error_is_recorded_in_fixed_words(app: FastAPI) -> None:
    """A job's error is served by /jobs: a database error's text (statement, bound values,
    the row PostgreSQL quotes, the database's host) stays in the worker's log (F4)."""
    from sqlalchemy.exc import IntegrityError

    reg = JobRegistry()

    async def clash(_: JobContext, _payload: dict[str, Any]) -> dict[str, int]:
        raise IntegrityError(
            "INSERT INTO bank_transaction (description) VALUES ($1)",
            ("Maria Example rent",),
            Exception("duplicate key\nDETAIL:  Key (description)=(Maria Example rent)"),
        )

    async def apikey(_: JobContext, _payload: dict[str, Any]) -> dict[str, int]:
        raise RuntimeError("GET https://www.example.com/query?symbol=X&apikey=KEY123 failed")

    reg.register(JobDescriptor("t.clash", clash, {"trigger": "interval", "hours": 1}))
    reg.register(JobDescriptor("t.apikey", apikey, {"trigger": "interval", "hours": 1}))
    ctx = _ctx(app)
    clashed = await run_job(ctx, "t.clash", registry=reg)
    assert clashed.status == "failed" and clashed.error is not None
    assert "Maria" not in clashed.error and "INSERT" not in clashed.error
    assert "IntegrityError" in clashed.error
    keyed = await run_job(ctx, "t.apikey", registry=reg)
    assert keyed.error is not None and "KEY123" not in keyed.error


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


async def test_queued_payload_reaches_the_job_and_survives_the_result(app: FastAPI) -> None:
    reg = JobRegistry()
    seen: list[dict[str, Any]] = []

    async def echo(_: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
        seen.append(payload)
        return {"ran": True}

    reg.register(JobDescriptor("t.echo", echo, {"trigger": "interval", "hours": 1}))
    ctx = _ctx(app)
    async with ctx.session_factory() as s:
        queued = await enqueue(s, "t.echo", {"account_id": "abc"}, registry=reg)
        await s.commit()
        queued_id = queued.id
    async with ctx.session_factory() as s:
        row = await s.get(JobRun, queued_id)
        assert row is not None
        done = await run_job(ctx, "t.echo", row, registry=reg)
    assert seen == [{"account_id": "abc"}]
    # The result lands in metadata; the input is still readable next to it.
    assert done.metadata_ == {"ran": True}
    assert done.payload == {"account_id": "abc"}


async def test_scheduled_run_gets_an_empty_payload(app: FastAPI) -> None:
    reg = JobRegistry()
    seen: list[dict[str, Any]] = []

    async def echo(_: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
        seen.append(payload)
        return {}

    reg.register(JobDescriptor("t.sched", echo, {"trigger": "interval", "hours": 1}))
    await run_job(_ctx(app), "t.sched", registry=reg)
    assert seen == [{}]


async def test_queued_runs_wait_as_queued_until_their_turn(app: FastAPI) -> None:
    # The poll used to mark every queued run "running" before working through them, so the
    # ones still waiting looked as if they had started.
    reg = JobRegistry()
    seen: list[list[str]] = []
    ctx = _ctx(app)

    async def record(_: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
        async with ctx.session_factory() as s:
            q = (
                select(JobRun.status)
                .where(JobRun.job_name == "t.wait")
                .order_by(JobRun.created_at, JobRun.id)
            )
            seen.append(list((await s.execute(q)).scalars()))
        return {}

    reg.register(JobDescriptor("t.wait", record, {"trigger": "interval", "hours": 1}))
    async with ctx.session_factory() as s:
        await enqueue(s, "t.wait", registry=reg)
        await enqueue(s, "t.wait", registry=reg)
        await s.commit()
    assert await poll_queued(ctx, registry=reg) == 2
    assert seen == [["running", "queued"], ["success", "running"]]


async def test_a_run_the_worker_never_finished_is_failed_on_start(app: FastAPI) -> None:
    ctx = _ctx(app)
    async with ctx.session_factory() as s:
        stuck = JobRun(job_name="maintenance.prune_sessions", status="running")
        waiting = JobRun(job_name="maintenance.prune_sessions", status="queued")
        s.add_all([stuck, waiting])
        await s.commit()
        stuck_id, waiting_id = stuck.id, waiting.id
    assert await fail_interrupted(ctx) == 1
    async with ctx.session_factory() as s:
        row = await s.get(JobRun, stuck_id)
        assert row is not None and row.status == "failed" and row.finished_at is not None
        assert row.error is not None and "interrupted" in row.error.lower()
        # A queued run never started: the poll will still pick it up.
        still = await s.get(JobRun, waiting_id)
        assert still is not None and still.status == "queued"


async def _noop(_: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
    return {}


def _daily_at(moment: datetime) -> ScheduleFunc:
    async def schedule(_: SettingsService) -> dict[str, Any] | None:
        return {"trigger": "cron", "hour": moment.hour, "minute": moment.minute}

    return schedule


async def test_a_settings_driven_job_waits_for_its_first_slot_after_the_worker_started(
    household: Household, app: FastAPI
) -> None:
    reg = JobRegistry()
    reg.register(
        JobDescriptor("t.slot", _noop, schedule=_daily_at(datetime.now(UTC) - timedelta(hours=1)))
    )
    ctx = _ctx(app)  # started just now: the slot an hour ago came before it
    assert await enqueue_due(ctx, registry=reg) == []
    ctx.started_at = datetime.now(UTC) - timedelta(hours=2)
    assert await enqueue_due(ctx, registry=reg) == ["t.slot"]


async def test_one_run_per_slot_and_one_catch_up_after_downtime(
    household: Household, app: FastAPI
) -> None:
    real = datetime.now(UTC)
    reg = JobRegistry()
    reg.register(JobDescriptor("t.slot", _noop, schedule=_daily_at(real - timedelta(hours=1))))
    ctx = _ctx(app)
    ctx.started_at = real - timedelta(days=3)
    assert await enqueue_due(ctx, real, reg) == ["t.slot"]
    assert await enqueue_due(ctx, real, reg) == []  # still queued: that covers the slot
    # Run exactly that row (poll_queued would also pick up other tests' leftovers).
    async with ctx.session_factory() as s:
        queued = await jobs_service.latest_run(s, "t.slot")
    assert queued is not None
    assert (await run_job(ctx, "t.slot", queued, registry=reg)).status == "success"
    assert await enqueue_due(ctx, real, reg) == []  # it ran after the slot
    later = real + timedelta(days=3)  # the worker was down for three slots
    assert await enqueue_due(ctx, later, reg) == ["t.slot"]  # one catch-up, not three
    assert await enqueue_due(ctx, later, reg) == []


async def test_a_job_switched_off_is_never_queued(household: Household, app: FastAPI) -> None:
    async def off(_: SettingsService) -> dict[str, Any] | None:
        return None

    reg = JobRegistry()
    reg.register(JobDescriptor("t.off", _noop, schedule=off))
    ctx = _ctx(app)
    ctx.started_at = datetime.now(UTC) - timedelta(days=30)
    assert await enqueue_due(ctx, registry=reg) == []


async def test_a_broken_schedule_does_not_stop_the_others(
    household: Household, app: FastAPI
) -> None:
    async def broken(_: SettingsService) -> dict[str, Any] | None:
        raise RuntimeError("bad setting")

    reg = JobRegistry()
    reg.register(JobDescriptor("t.a", _noop, schedule=broken))
    reg.register(
        JobDescriptor("t.b", _noop, schedule=_daily_at(datetime.now(UTC) - timedelta(hours=1)))
    )
    ctx = _ctx(app)
    ctx.started_at = datetime.now(UTC) - timedelta(days=2)
    assert await enqueue_due(ctx, registry=reg) == ["t.b"]


async def test_the_scheduler_leaves_settings_driven_jobs_to_enqueue_due(app: FastAPI) -> None:
    reg = JobRegistry()
    reg.register(JobDescriptor("t.fixed", _noop, {"trigger": "interval", "hours": 1}))
    reg.register(JobDescriptor("t.settings", _noop, schedule=_daily_at(datetime.now(UTC))))
    sched = build_scheduler(_ctx(app), registry=reg)
    assert {j.id for j in sched.get_jobs()} == {"t.fixed", "_poll_queued", "_enqueue_due"}


async def test_a_one_off_date_that_passed_before_the_start_is_still_due(app: FastAPI) -> None:
    passed = datetime.now(UTC) - timedelta(hours=1)
    ahead = datetime.now(UTC) + timedelta(hours=1)
    dates = {"t.passed": passed, "t.ahead": ahead}

    def once(name: str) -> ScheduleFunc:
        async def schedule(_svc: SettingsService) -> dict[str, Any]:
            return {"trigger": "date", "run_date": dates[name].isoformat()}

        return schedule

    reg = JobRegistry()
    for name in dates:
        reg.register(JobDescriptor(name, _noop, schedule=once(name)))
    ctx = _ctx(app)  # started now, after `passed`
    assert await enqueue_due(ctx, registry=reg) == ["t.passed"]
    async with ctx.session_factory() as s:
        await s.execute(
            update(JobRun).where(JobRun.job_name == "t.passed").values(status="success")
        )
        await s.commit()
    assert await enqueue_due(ctx, registry=reg) == []  # its run came after the date


async def test_every_fixed_slot_runs_once_on_wake_however_late(app: FastAPI) -> None:
    # A sleeping host misses slots: APScheduler's default grace of 1 s would skip them.
    reg = JobRegistry()
    reg.register(JobDescriptor("t.hourly", _noop, {"trigger": "interval", "hours": 1}))
    reg.register(JobDescriptor("t.nightly", _noop, {"trigger": "cron", "hour": 23, "minute": 30}))
    sched = build_scheduler(_ctx(app), registry=reg, stop=asyncio.Event())
    jobs = {j.id: j for j in sched.get_jobs()}
    for name in ("t.hourly", "t.nightly", "_enqueue_due"):
        assert jobs[name].coalesce is True, name
        assert jobs[name].misfire_grace_time is None, name
    # The pollers just tick again a few seconds after the wake: nothing to catch up.
    for name in ("_poll_queued", "_watch_restore"):
        assert jobs[name].coalesce is True, name


async def test_a_settings_driven_slot_missed_while_asleep_is_queued_once_on_wake(
    household: Household, app: FastAPI
) -> None:
    woke = datetime.now(UTC)
    missed = woke - timedelta(hours=5)  # the host slept through it
    reg = JobRegistry()
    reg.register(JobDescriptor("t.asleep", _noop, schedule=_daily_at(missed)))
    ctx = _ctx(app)
    ctx.started_at = woke - timedelta(days=2)  # the worker was up, then the host slept
    async with ctx.session_factory() as s:  # it ran at the slot before
        s.add(
            JobRun(
                job_name="t.asleep",
                status="success",
                created_at=missed - timedelta(days=1),
                finished_at=missed - timedelta(days=1),
            )
        )
        await s.commit()
    assert await enqueue_due(ctx, woke, reg) == ["t.asleep"]
    assert await enqueue_due(ctx, woke + timedelta(seconds=60), reg) == []  # the next tick
    async with ctx.session_factory() as s:
        queued = await jobs_service.latest_run(s, "t.asleep")
    assert queued is not None
    assert (await run_job(ctx, "t.asleep", queued, registry=reg)).status == "success"
    assert await enqueue_due(ctx, woke + timedelta(minutes=2), reg) == []  # it covered the slot
