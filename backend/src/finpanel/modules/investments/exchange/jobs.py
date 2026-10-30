"""Kraken's sync: every six hours (as bank accounts are), for every connected Kraken account;
`{"account_id": ...}` (Sync all, the Investments ↻) syncs just that one. Each account in a
session of its own, so one account's failure never touches another's. A refused key or no
answer is the account's sync status (`exchange.service.sync_account`), never the run's
failure: the next run asks again.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.investments.exchange import service
from finpanel.modules.investments.pricing import service as pricing_service
from finpanel.modules.settings.service import SettingsService
from finpanel.worker.runner import JobContext

log = logging.getLogger("finpanel.investments")

JOB_NAME = service.JOB_NAME


def _target(payload: dict[str, Any]) -> uuid.UUID | None:
    if "account_id" not in payload:
        return None
    try:
        return uuid.UUID(str(payload["account_id"]))
    except ValueError:
        # Only finpanel queues these: a bad one is a bug or tampering, and the run fails.
        raise ValueError("kraken sync: account_id is not an id") from None


async def kraken_sync(ctx: JobContext, payload: dict[str, Any]) -> dict[str, Any]:
    only = _target(payload)
    async with ctx.session_factory() as session:
        accounts = [only] if only is not None else await service.connected_accounts(session)
    statuses: dict[str, int] = {}
    # As bank sync's: each account whose sync didn't end `ok`, for the page following the run.
    failures: list[dict[str, str]] = []
    async with ctx.session_factory() as budget:
        # The Alpha Vantage budget is never written here (coins are CoinGecko's), but the
        # facade is built the one way.
        pricing = await pricing_service.FACTORY(SettingsService(budget, ctx.data_keys))
        try:
            for account_id in accounts:
                async with ctx.session_factory() as session:
                    settings = SettingsService(session, ctx.data_keys)
                    try:
                        synced = await service.sync_account(
                            session, ctx.data_keys, settings, pricing, account_id
                        )
                    except Exception as exc:
                        # As bank sync: one account's failure (a dropped connection, a bug)
                        # stays that account's, recorded on it; the others still sync.
                        await session.rollback()
                        log.warning(
                            "kraken sync failed",
                            extra={"account_id": str(account_id), "error": type(exc).__name__},
                        )
                        if await service.is_gone(session, account_id):
                            # Deleted while Kraken was asked (Ruling 116 M3): nothing to
                            # record it on, and no failure to report for it.
                            continue
                        await service.record_crash(session, account_id)
                        statuses["error"] = statuses.get("error", 0) + 1
                        failures.append({"account_id": str(account_id), "status": "error"})
                        continue
                if synced is not None:
                    statuses[synced.status] = statuses.get(synced.status, 0) + 1
                    if synced.status != "ok":
                        failures.append({"account_id": str(account_id), "status": synced.status})
        finally:
            await pricing.aclose()
    out: dict[str, Any] = {
        "status": "ok",
        "synced": sum(statuses.values()),
        "by_status": statuses,
        "failures": failures,
    }
    if only is not None:
        out["account_id"] = str(only)
    return out


def register() -> None:
    """Idempotent, so the API and the worker can both call it."""
    if any(d.name == JOB_NAME for d in job_registry.all()):
        return
    job_registry.register(
        JobDescriptor(
            JOB_NAME,
            kraken_sync,
            {"trigger": "interval", "hours": 6},
            "Sync Kraken balances",
        )
    )
