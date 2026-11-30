from __future__ import annotations

import asyncio
import logging
import signal

from finpanel.core import master_key, restore_gate
from finpanel.core.config import Settings, get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.logging import configure_logging
from finpanel.core.models_registry import import_all_models
from finpanel.core.registry import settings_registry
from finpanel.modules.settings.service import DataKeyProvider
from finpanel.worker import maintenance
from finpanel.worker.runner import JobContext, build_scheduler, fail_interrupted

log = logging.getLogger("finpanel.worker")

PARK_POLL_S = 2.0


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
    never sorts them. The backup job, its settings, Google Drive's and investments' register the
    same way.
    """
    from finpanel.modules.backup import descriptors as backup_descriptors
    from finpanel.modules.banking import descriptors as banking_descriptors
    from finpanel.modules.banking import jobs as banking_jobs
    from finpanel.modules.expenses import descriptors as expenses_descriptors
    from finpanel.modules.gdrive import descriptors as gdrive_descriptors
    from finpanel.modules.investments import descriptors as investments_descriptors
    from finpanel.modules.plan import descriptors as plan_descriptors
    from finpanel.modules.settings.descriptors import register_all
    from finpanel.modules.trackers import descriptors as trackers_descriptors

    import_all_models()
    if not settings_registry.all():
        register_all(settings_registry)
    maintenance.register()
    banking_jobs.register()
    banking_descriptors.register()
    expenses_descriptors.register()
    plan_descriptors.register()
    gdrive_descriptors.register()
    backup_descriptors.register()
    investments_descriptors.register()
    trackers_descriptors.register()


async def start(ctx: JobContext) -> None:
    """What the worker does once, before its scheduler runs."""
    from finpanel.modules.backup.service import store_schedule_default

    await fail_interrupted(ctx)
    try:
        await store_schedule_default(ctx)
    except Exception:  # noqa: BLE001 - backups must still run; status just stays silent
        log.exception("could not store the default backup schedule")


async def park(settings: Settings, poll: float = PARK_POLL_S) -> None:
    """While a restore holds the flag: no connection, no work, only the answer that the worker
    is parked. Docker restarts a worker that parked and exited; this is where it waits."""
    while restore_gate.is_raised(settings.data_dir):
        restore_gate.acknowledge(settings.data_dir)
        await asyncio.sleep(poll)


def configure_worker_logging(level: str) -> None:
    """The shared setup, minus APScheduler's line for every run of every job ("Running job",
    "executed successfully"): watch_restore every 2 s and poll_queued every 10 s make that
    about 100k lines a day. Its warnings (a missed run) and errors (a job that raised) still
    come through, and the runner logs each queued run's outcome itself. DEBUG shows it all."""
    configure_logging(level)
    if logging.getLogger().getEffectiveLevel() > logging.DEBUG:
        logging.getLogger("apscheduler.executors").setLevel(logging.WARNING)


async def main() -> None:
    settings = get_settings()
    configure_worker_logging(settings.log_level)
    register_registries()
    # Before anything that connects or reads the key: a restore may be swapping both.
    await park(settings)
    engine = make_engine(settings.database_url.get_secret_value())
    data_keys = DataKeyProvider(master_key.resolve(settings, create=True).key)
    ctx = JobContext(make_session_factory(engine), settings, data_keys)
    await start(ctx)
    stop = asyncio.Event()
    sched = build_scheduler(ctx, stop=stop)
    sched.start()
    log.info("worker started", extra={"jobs": [j.id for j in sched.get_jobs()]})
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    await stop.wait()
    sched.shutdown(wait=True)
    await engine.dispose()
    if restore_gate.is_raised(settings.data_dir):
        # Parked for a restore, nothing in hand and no connection open: say so, then exit.
        # Docker starts the worker again, and `park` holds it until the flag is lowered.
        restore_gate.acknowledge(settings.data_dir)
        log.info("worker parked for a restore")


if __name__ == "__main__":
    asyncio.run(main())
