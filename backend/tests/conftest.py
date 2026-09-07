from __future__ import annotations

import base64
from collections.abc import AsyncIterator, Iterator

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from testcontainers.postgres import PostgresContainer

from finpanel.core.config import reset_settings_cache
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.migrations import run_migrations

MASTER_KEY = base64.b64encode(b"\x01" * 32).decode()


@pytest.fixture(scope="session")
def pg_url() -> Iterator[str]:
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as pg:
        url = pg.get_connection_url()
        run_migrations(url)
        yield url


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch, pg_url: str) -> None:
    monkeypatch.setenv("FINPANEL_ENV", "development")
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "http://testserver")
    monkeypatch.setenv("FINPANEL_MASTER_KEY", MASTER_KEY)
    monkeypatch.setenv("DATABASE_URL", pg_url)
    reset_settings_cache()


@pytest.fixture
async def engine(pg_url: str) -> AsyncIterator[AsyncEngine]:
    eng = make_engine(pg_url)
    yield eng
    await eng.dispose()


@pytest.fixture
async def db(engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    """A session whose work is rolled back after each test."""
    async with engine.connect() as conn:
        trans = await conn.begin()
        factory = make_session_factory(engine)
        session = factory(bind=conn, join_transaction_mode="create_savepoint")
        try:
            yield session
        finally:
            await session.close()
            await trans.rollback()
