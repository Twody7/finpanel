from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import create_async_engine

from finpanel.core.db import Base
from finpanel.core.models_registry import import_all_models

BACKEND_DIR = Path(__file__).resolve().parents[1]


def _config(url: str) -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", url)
    return cfg


def test_the_expenses_migration_downgrades_and_upgrades_cleanly(pg_url: str) -> None:
    """Round-trips 0003 on the session database and leaves it at head for later tests."""
    cfg = _config(pg_url)
    command.downgrade(cfg, "0002")
    command.upgrade(cfg, "head")


def _app_table(obj: Any, name: str | None, type_: str, reflected: bool, _: Any) -> bool:
    """Only the application's own tables: test modules map throwaway tables onto `Base` too."""
    if type_ != "table":
        return True
    return reflected or any(
        m.local_table is obj and m.class_.__module__.startswith("finpanel.")
        for m in Base.registry.mappers
    )


def _drift(connection: Connection) -> list[Any]:
    ctx = MigrationContext.configure(connection, opts={"include_object": _app_table})
    return list(compare_metadata(ctx, Base.metadata))


def test_the_schema_at_head_matches_the_models(pg_url: str) -> None:
    """A model change without its migration (or the reverse) shows up here, not in production."""
    command.upgrade(_config(pg_url), "head")
    import_all_models()

    async def diff() -> list[Any]:
        engine = create_async_engine(pg_url)
        try:
            async with engine.connect() as conn:
                return await conn.run_sync(_drift)
        finally:
            await engine.dispose()

    assert asyncio.run(diff()) == []
