from __future__ import annotations

import base64
from collections.abc import AsyncIterator, Iterator

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from testcontainers.postgres import PostgresContainer

from finpanel.core.config import reset_settings_cache
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.migrations import run_migrations
from finpanel.main import create_app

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
    # High enough that multi-login tests in this suite don't trip the auth rate limit;
    # later tasks monkeypatch this back down to exercise the real limit.
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE", "1000")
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


@pytest.fixture
async def app(pg_url: str) -> AsyncIterator[FastAPI]:
    application = create_app()
    async with application.router.lifespan_context(application):
        yield application


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
        yield c


@pytest.fixture
async def client_prod(
    monkeypatch: pytest.MonkeyPatch, pg_url: str
) -> AsyncIterator[httpx.AsyncClient]:
    monkeypatch.setenv("FINPANEL_ENV", "production")
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "https://testserver")
    reset_settings_cache()
    application = create_app()
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            yield c
