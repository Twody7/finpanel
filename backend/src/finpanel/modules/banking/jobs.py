"""The scheduled sync, and the targeted run behind "Sync now".

One job serves both: the scheduler calls it with an empty payload and it walks every due
account; "Sync now" enqueues it with `{"account_id": ...}` and it walks exactly one.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from finpanel.core.errors import AppError
from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.banking import service, sync
from finpanel.modules.banking.deps import build_provider
from finpanel.modules.banking.models import Account
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.banking")

JOB_NAME = "banking.sync_accounts"


async def sync_accounts(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    targeted = payload.get("account_id")
    async with ctx.session_factory() as session:
        expired = await service.expire_due_connections(session)
        await session.commit()

    async with ctx.session_factory() as session:
        settings_service = SettingsService(session, ctx.data_keys)
        try:
            # No PSU headers: nobody is present. That is correct for an account information
            # request made by a background job.
            provider = await build_provider(settings_service)
        except AppError as exc:
            # Not a failure of this run so much as of the setup. Say so plainly in the run's
            # metadata rather than raising and marking the job failed every hour for ever.
            log.info("banking sync skipped: not configured")
            return {
                "status": "not_configured",
                "detail": exc.detail,
                "synced": 0,
                "expired": expired,
            }

        try:
            if targeted is not None:
                # The id was already validated by the route that enqueued this run; a
                # malformed or unknown id here must do nothing, never fall back to a full
                # sweep of the household.
                try:
                    account_id = uuid.UUID(str(targeted))
                except ValueError:
                    account = None
                else:
                    account = await session.get(Account, account_id)
                accounts = (
                    [account]
                    if account is not None
                    and account.kind == "bank"
                    and account.archived_at is None
                    else []
                )
            else:
                accounts = await sync.due_accounts(session)

            results = []
            for account in accounts:
                result = await sync.sync_account(session, provider, account)
                # Commit per account: one bank's failure must never roll back another's rows.
                await session.commit()
                results.append(result)
        finally:
            await provider.aclose()

    failures = [
        {"account_id": r.account_id, "status": r.status} for r in results if r.status != "ok"
    ]
    return {
        "status": "ok",
        "expired": expired,
        "synced": len(results),
        "created": sum(r.created for r in results),
        "updated": sum(r.updated for r in results),
        "removed": sum(r.removed for r in results),
        "failures": failures,
    }


def register() -> None:
    """Idempotent, so the API and the worker entrypoint can both call it."""
    if any(d.name == JOB_NAME for d in job_registry.all()):
        return
    job_registry.register(
        JobDescriptor(
            JOB_NAME,
            sync_accounts,
            {"trigger": "interval", "hours": 1},
            "Sync bank balances and transactions",
        )
    )
