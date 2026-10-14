from __future__ import annotations

import asyncio
import logging
import signal

from finpanel.core import master_key
from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.logging import configure_logging
from finpanel.core.models_registry import import_all_models
from finpanel.core.registry import settings_registry
from finpanel.modules.settings.service import DataKeyProvider
from finpanel.worker import maintenance
from finpanel.worker.runner import JobContext, build_scheduler, fail_interrupted

log = logging.getLogger("finpanel.worker")


def register_registries() -> None:
    """Populate the registries and SQLAlchemy model metadata this process needs.

    The worker never imports `finpanel.main`, so nothing else registers these for it. Settings
    descriptors matter as much as the jobs: `SettingsService.get()` looks every key up in the
    registry, so without this a job that reads a setting raises KeyError instead of running.
    `import_all_models()` matters the same way for the ORM: without it, foreign keys to
    tables the worker never happened to import (e.g. `account.household_id -> household.id`)
    fail with `NoReferencedTableError` the first time a query actually needs them, rather than
    at import time - see `core/models_registry.py` for the full explanation.
    Sync hooks matter the same way: without them the worker's bank sync stores entries but
    never sorts them. The backup job and its settings register the same way.
    """
    from finpanel.modules.backup import descriptors as backup_descriptors
    from finpanel.modules.banking import jobs as banking_jobs
    from finpanel.modules.expenses import descriptors as expenses_descriptors
    from finpanel.modules.plan import descriptors as plan_descriptors
    from finpanel.modules.settings.descriptors import register_all

    import_all_models()
    if not settings_registry.all():
        register_all(settings_registry)
    maintenance.register()
    banking_jobs.register()
    expenses_descriptors.register()
    plan_descriptors.register()
    backup_descriptors.register()


async def start(ctx: JobContext) -> None:
    """What the worker does once, before its scheduler runs."""
    from finpanel.modules.backup.service import store_schedule_default

    await fail_interrupted(ctx)
    try:
        await store_schedule_default(ctx)
    except Exception:  # noqa: BLE001 - backups must still run; status just stays silent
        log.exception("could not store the default backup schedule")


async def main() -> None:
    settings = get_settings()
    configure_logging(settings.log_level)
    register_registries()
    engine = make_engine(settings.database_url.get_secret_value())
    data_keys = DataKeyProvider(master_key.resolve(settings, create=True).key)
    ctx = JobContext(make_session_factory(engine), settings, data_keys)
    await start(ctx)
    sched = build_scheduler(ctx)
    sched.start()
    logging.getLogger("finpanel.worker").info(
        "worker started", extra={"jobs": [j.id for j in sched.get_jobs()]}
    )
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    sched.shutdown(wait=True)
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
