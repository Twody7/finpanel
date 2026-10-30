from __future__ import annotations

import base64
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from testcontainers.postgres import PostgresContainer

from finpanel.core.config import reset_settings_cache
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.migrations import run_migrations
from finpanel.main import create_app
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import create_user
from finpanel.modules.household.models import Household

MASTER_KEY = base64.b64encode(b"\x01" * 32).decode()
PASSWORD = "Pa55word!x"
# Bootstrap always needs a token; the suite fixes it through the environment.
BOOTSTRAP_TOKEN = "test-setup-token"


@pytest.fixture(scope="session")
def pg_container() -> Iterator[PostgresContainer]:
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as pg:
        yield pg


@pytest.fixture(scope="session")
def pg_url(pg_container: PostgresContainer) -> str:
    url = pg_container.get_connection_url()
    run_migrations(url)
    return url


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch, pg_url: str) -> None:
    monkeypatch.setenv("FINPANEL_ENV", "development")
    monkeypatch.setenv("FINPANEL_PUBLIC_URL", "http://testserver")
    monkeypatch.setenv("FINPANEL_MASTER_KEY", MASTER_KEY)
    monkeypatch.setenv("FINPANEL_BOOTSTRAP_TOKEN", BOOTSTRAP_TOKEN)
    monkeypatch.setenv("DATABASE_URL", pg_url)
    # High enough that multi-login tests in this suite don't trip the auth rate limit;
    # later tasks monkeypatch this back down to exercise the real limit.
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE", "1000")
    reset_settings_cache()


@pytest.fixture(autouse=True)
def _restore_slot_free() -> Iterator[None]:
    """The restore slot is one per process (modules/backup/slot.py): whatever a test leaves in
    it, failing or not, never reaches the next one."""
    yield
    from finpanel.modules.backup.slot import SLOT

    SLOT._held = None


class FakeExchangeClient:
    def __init__(self, fake: FakeExchange) -> None:
        self.fake = fake

    async def balances(self) -> list[Any]:
        self.fake.calls += 1
        if self.fake.error is not None:
            raise self.fake.error
        return list(self.fake.balances)

    async def aclose(self) -> None:
        self.fake.closed += 1


class FakeExchange:
    """What `exchange.service.FACTORY` builds in every test: an in-memory Kraken. `balances`
    is what it reports (`ExchangeBalance`s), `error` what it raises instead; `keys` records
    each (key, secret) a client was built with."""

    def __init__(self) -> None:
        self.balances: list[Any] = []
        self.error: Exception | None = None
        self.keys: list[tuple[str, str]] = []
        self.calls = 0
        self.closed = 0

    def build(self, key: str, secret: str) -> FakeExchangeClient:
        self.keys.append((key, secret))
        return FakeExchangeClient(self)


@pytest.fixture(autouse=True)
def fake_exchange(monkeypatch: pytest.MonkeyPatch) -> FakeExchange:
    """Nothing in the suite reaches Kraken: every client is this fake's."""
    from finpanel.modules.investments.exchange import service as exchange_service

    fake = FakeExchange()
    monkeypatch.setattr(exchange_service, "FACTORY", fake.build)
    return fake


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


@pytest.fixture
async def household(app: FastAPI) -> AsyncIterator[Household]:
    """A committed household; removed after the test so the DB is clean between tests."""
    factory = app.state.session_factory
    async with factory() as s:
        h = Household(name="Test household")
        s.add(h)
        await s.commit()
        await s.refresh(h)
    yield h
    async with factory() as s:
        await s.execute(
            text(
                "truncate exchange_connection, instrument_logo, investment_month_close, "
                "valuation_snapshot, fx_rate, "
                "price, ledger_entry, holding, instrument, household_child, "
                "month_close_category, month_close_balance, month_close, plan_transfer, "
                "plan_line, monthly_plan, plan_account, imported_month_total, expense_import, "
                "categorisation_rule_option, "
                "categorisation_rule, bank_transaction, account_balance, account, "
                "bank_authorization, bank_connection, audit_log, session, pre_auth, setting, "
                'category, "user", household, job_run cascade'
            )
        )
        await s.commit()


@pytest.fixture
async def user(app: FastAPI, household: Household) -> User:
    async with app.state.session_factory() as s:
        u = await create_user(s, household.id, "dave", PASSWORD)
        await s.commit()
        await s.refresh(u)
        return u


@pytest.fixture
async def logged_in(client: httpx.AsyncClient, user: User) -> httpx.AsyncClient:
    r = await client.post(
        "/api/v1/auth/login", json={"username": user.username, "password": PASSWORD}
    )
    assert r.status_code == 200
    return client
