from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, cast

from sqlalchemy import CursorResult, delete, or_, text

from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.auth.models import PreAuth, Session
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext


async def prune_sessions(ctx: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
    now = datetime.now(UTC)
    async with ctx.session_factory() as s:
        r1 = await s.execute(
            delete(Session).where(
                or_(
                    Session.expires_at < now,
                    Session.idle_expires_at < now,
                    Session.revoked_at.is_not(None),
                )
            )
        )
        r2 = await s.execute(delete(PreAuth).where(PreAuth.expires_at < now))
        await s.commit()
    return {
        "deleted_sessions": cast(CursorResult[Any], r1).rowcount,
        "deleted_pre_auth": cast(CursorResult[Any], r2).rowcount,
    }


async def prune_audit_log(ctx: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
    async with ctx.session_factory() as s:
        days = int(await SettingsService(s, ctx.data_keys).get("security.audit_retention_days"))
        n = (await s.execute(text("select prune_audit_log(:d)"), {"d": days})).scalar_one()
        await s.commit()
    return {"deleted": n, "retention_days": days}


async def prune_job_runs(ctx: JobContext, _payload: dict[str, Any]) -> dict[str, Any]:
    cutoff = datetime.now(UTC) - timedelta(days=90)
    async with ctx.session_factory() as s:
        r = await s.execute(delete(JobRun).where(JobRun.created_at < cutoff))
        await s.commit()
    return {"deleted": cast(CursorResult[Any], r).rowcount}


def register() -> None:
    if any(d.name.startswith("maintenance.") for d in job_registry.all()):
        return
    job_registry.register(
        JobDescriptor(
            "maintenance.prune_sessions",
            prune_sessions,
            {"trigger": "interval", "hours": 1},
            "Delete expired and revoked sessions",
        )
    )
    job_registry.register(
        JobDescriptor(
            "maintenance.prune_audit_log",
            prune_audit_log,
            {"trigger": "cron", "hour": 3},
            "Apply audit log retention",
        )
    )
    job_registry.register(
        JobDescriptor(
            "maintenance.prune_job_runs",
            prune_job_runs,
            {"trigger": "cron", "hour": 3, "minute": 30},
            "Delete job runs older than 90 days",
        )
    )
