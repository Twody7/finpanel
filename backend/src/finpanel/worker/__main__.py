from __future__ import annotations

import asyncio
import logging
import signal

from finpanel.core import master_key
from finpanel.core.config import get_settings
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.logging import configure_logging
from finpanel.modules.settings.service import DataKeyProvider
from finpanel.worker import maintenance
from finpanel.worker.runner import JobContext, build_scheduler


async def main() -> None:
    from finpanel.modules.banking import jobs as banking_jobs

    settings = get_settings()
    configure_logging(settings.log_level)
    maintenance.register()
    banking_jobs.register()
    engine = make_engine(settings.database_url.get_secret_value())
    data_keys = DataKeyProvider(master_key.resolve(settings, create=True).key)
    ctx = JobContext(make_session_factory(engine), settings, data_keys)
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
