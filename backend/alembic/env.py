from __future__ import annotations

import asyncio
import os

from alembic import context
from sqlalchemy.ext.asyncio import create_async_engine

from finpanel.core.db import Base

# Import every module's models so autogenerate sees them.
import finpanel.core.audit  # noqa: F401
import finpanel.modules.auth.models  # noqa: F401
import finpanel.modules.banking.models  # noqa: F401
import finpanel.modules.categories.models  # noqa: F401
import finpanel.modules.household.models  # noqa: F401
import finpanel.modules.jobs.models  # noqa: F401
import finpanel.modules.settings.models  # noqa: F401

config = context.config
target_metadata = Base.metadata


def _url() -> str:
    return config.get_main_option("sqlalchemy.url") or os.environ["DATABASE_URL"]


def run_migrations_offline() -> None:
    context.configure(url=_url(), target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def _do_run(connection) -> None:  # type: ignore[no-untyped-def]
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    engine = create_async_engine(_url())
    async with engine.connect() as conn:
        await conn.run_sync(_do_run)
    await engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
