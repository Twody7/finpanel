"""The scheduled sync, and the targeted runs behind Sync all.

One job serves both: the scheduler calls it with an empty payload and it walks every due
account; Sync all (`POST /accounts/sync`) enqueues one run per account with
`{"account_id": ...}`, and each walks exactly that one.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy.orm.exc import ObjectDeletedError, StaleDataError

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
        accounts: list[Account] | None = None
        if targeted is not None:
            # Resolve the target before anything provider-related: it is a pure database
            # lookup, needs no HTTP client, and a malformed or unknown id must do nothing -
            # never fall back to a full sweep of the household. The id was already
            # validated by the route that enqueued this run, so a failure here can only be
            # a stale or tampered payload.
            try:
                account_id = uuid.UUID(str(targeted))
            except ValueError:
                account = None
            else:
                account = await session.get(Account, account_id)
            if (
                account is None
                or account.kind != "bank"
                or account.archived_at is not None
                # Disconnected or expired: the sweep skips it (`due_accounts`), and so does
                # a run queued before the disconnect.
                or not await service.is_connected(session, account)
            ):
                return {
                    "status": "ok",
                    "expired": expired,
                    "synced": 0,
                    "created": 0,
                    "updated": 0,
                    "removed": 0,
                    "failures": [],
                    "account_id": targeted,
                }
            accounts = [account]

        settings_service = SettingsService(session, ctx.data_keys)
        try:
            # No PSU headers: nobody is present. That is correct for an account information
            # request made by a background job.
            provider = await build_provider(settings_service)
        except AppError as exc:
            # Not a failure of this run so much as of the setup. Say so plainly in the run's
            # metadata rather than raising and marking the job failed every hour for ever.
            # Still reached on the untargeted sweep path even after the reordering above, so
            # an unconfigured instance keeps reporting this instead of a misleading "ok".
            log.info("banking sync skipped: not configured")
            not_configured: dict[str, Any] = {
                "status": "not_configured",
                "detail": exc.detail,
                "synced": 0,
                "expired": expired,
            }
            if targeted is not None:
                not_configured["account_id"] = targeted
            return not_configured

        try:
            if accounts is None:
                accounts = await sync.due_accounts(session)

            results = []
            for account_id in [a.id for a in accounts]:
                # Re-read at its turn: the list was loaded up front, and an account deleted
                # since (Admin -> Accounts, or a connection removed with its accounts) is
                # skipped rather than failing on rows that can no longer reference it.
                current = await session.get(Account, account_id, populate_existing=True)
                if current is None:
                    continue
                try:
                    result = await sync.sync_account(session, provider, current)
                    # Commit per account: one bank's failure must never roll back another's
                    # rows.
                    await session.commit()
                except (StaleDataError, ObjectDeletedError):
                    # Deleted while its own sync ran (the delete waits on no lock this run
                    # holds): whatever flushed onto the vanished row is dropped, and the
                    # accounts behind it still sync.
                    await session.rollback()
                    log.info(
                        "account deleted during its sync", extra={"account_id": str(account_id)}
                    )
                    continue
                results.append(result)
        finally:
            await provider.aclose()

    failures = [
        {"account_id": r.account_id, "status": r.status} for r in results if r.status != "ok"
    ]
    final: dict[str, Any] = {
        "status": "ok",
        "expired": expired,
        "synced": len(results),
        "created": sum(r.created for r in results),
        "updated": sum(r.updated for r in results),
        "removed": sum(r.removed for r in results),
        "failures": failures,
    }
    if targeted is not None:
        final["account_id"] = targeted
    return final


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
