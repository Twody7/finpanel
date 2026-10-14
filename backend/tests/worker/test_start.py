"""What the worker does once as it starts, before its scheduler runs."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.models import Setting
from finpanel.worker.__main__ import start
from finpanel.worker.runner import JobContext

SCHEDULE = "backup.schedule"


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def _row(app: FastAPI) -> Setting | None:
    async with app.state.session_factory() as s:
        return (
            await s.execute(select(Setting).where(Setting.key == SCHEDULE))
        ).scalar_one_or_none()


async def _audits(app: FastAPI) -> list[AuditLog]:
    async with app.state.session_factory() as s:
        q = select(AuditLog).where(
            AuditLog.target_type == "setting", AuditLog.target_id == SCHEDULE
        )
        return list((await s.execute(q)).scalars())


async def test_a_start_stores_the_default_schedule_once_as_a_system_write(
    household: Household, app: FastAPI
) -> None:
    before = datetime.now(UTC)
    await start(_ctx(app))
    row = await _row(app)
    assert row is not None and row.value_plain == "daily" and row.updated_by is None
    assert row.updated_at >= before - timedelta(seconds=5)
    stored_at = row.updated_at
    await start(_ctx(app))
    again = await _row(app)
    assert again is not None and again.value_plain == "daily" and again.updated_at == stored_at
    audits = await _audits(app)
    assert len(audits) == 1
    assert audits[0].action == "setting.changed" and audits[0].actor_user_id is None
    assert audits[0].metadata_ == {"source": "worker"}


async def test_a_start_leaves_a_stored_schedule_alone(household: Household, app: FastAPI) -> None:
    long_ago = datetime.now(UTC) - timedelta(days=10)
    async with app.state.session_factory() as s:
        s.add(Setting(key=SCHEDULE, value_plain="weekly", created_at=long_ago, updated_at=long_ago))
        await s.commit()
    await start(_ctx(app))
    row = await _row(app)
    assert row is not None and row.value_plain == "weekly" and row.updated_at == long_ago
    assert await _audits(app) == []


async def test_two_workers_starting_at_once_store_it_once(
    household: Household, app: FastAPI
) -> None:
    await asyncio.gather(start(_ctx(app)), start(_ctx(app)))
    row = await _row(app)
    assert row is not None and row.value_plain == "daily"
    assert len(await _audits(app)) == 1


async def test_a_start_still_fails_the_runs_a_previous_worker_left_running(
    household: Household, app: FastAPI
) -> None:
    async with app.state.session_factory() as s:
        s.add(JobRun(job_name="backup.run", status="running"))
        await s.commit()
    await start(_ctx(app))
    async with app.state.session_factory() as s:
        statuses = (await s.execute(select(JobRun.status))).scalars().all()
    assert statuses == ["failed"]
