from __future__ import annotations

import base64
import os
import time
from collections.abc import AsyncIterator, Iterator
from typing import Any

import docker
import httpx
import pyotp
import pytest
from fastapi import FastAPI
from sqlalchemy import create_engine, make_url, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession
from testcontainers.postgres import PostgresContainer

from finpanel.core import crypto
from finpanel.core.config import reset_settings_cache
from finpanel.core.db import make_engine, make_session_factory
from finpanel.core.deps import SESSION_COOKIE
from finpanel.core.migrations import run_migrations
from finpanel.main import create_app
from finpanel.modules.auth import service as auth_service
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import create_user
from finpanel.modules.household.models import Household

MASTER_KEY = base64.b64encode(b"\x01" * 32).decode()
PASSWORD = "Pa55word!x"
# Bootstrap always needs a token; the suite fixes it through the environment.
BOOTSTRAP_TOKEN = "test-setup-token"
# The fixtures' 2FA secret: `pyotp.TOTP(TOTP_SECRET).now()` is a code they accept.
TOTP_SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"  # noqa: S105 - a test fixture's secret


# Parallel runs (pytest-xdist): at most this many workers, whatever the machine has.
MAX_WORKERS = 5
# The migrated database each worker's own is copied from.
TEMPLATE_DB = "finpanel_template"
# What the controller hands each worker: its database's URL and the shared server's container.
SHARED_PG = "finpanel_pg"


@pytest.hookimpl(tryfirst=True)
def pytest_cmdline_main(config: pytest.Config) -> None:
    """The whole suite (`pytest` with no paths, as `make test` and CI run it) is spread over
    pytest-xdist workers, one per CPU up to `MAX_WORKERS`. A run of chosen paths stays in one
    process, as does any run that says how to distribute (`-n 0`, `-n 4`, `--dist ...`) or
    turns xdist off (`-p no:xdist`). Set here rather than in `addopts`, where `-n` would break
    `-p no:xdist`.

    One Postgres serves the whole run: the controller starts it and migrates `TEMPLATE_DB` once
    (`pytest_configure_node`), and each worker gets a database of its own copied from it, so
    nothing in the database is shared between workers."""
    # This hook also runs inside every xdist worker, which carries no `-n` of its own: without
    # this, each worker would start a pool of its own, and so on.
    if hasattr(config, "workerinput"):
        return
    if not config.pluginmanager.hasplugin("xdist"):
        return
    if config.option.numprocesses is not None or config.option.dist != "no":
        return
    if config.args_source is not pytest.Config.ArgsSource.TESTPATHS:
        return
    config.option.numprocesses = min(MAX_WORKERS, os.cpu_count() or 1)
    config.option.dist = "worksteal"


def _new_postgres() -> PostgresContainer:
    # A throwaway server: durability is of no use to it.
    return PostgresContainer("postgres:16-alpine", driver="asyncpg").with_command(
        "postgres -c fsync=off -c synchronous_commit=off -c full_page_writes=off"
    )


def _admin_sql(url: str, *statements: str) -> None:
    """Runs `statements` on the server's `postgres` database, outside any transaction (as
    CREATE and DROP DATABASE must)."""
    admin = make_url(url).set(drivername="postgresql+psycopg", database="postgres")
    engine = create_engine(admin, isolation_level="AUTOCOMMIT")
    try:
        with engine.connect() as conn:
            for statement in statements:
                conn.execute(text(statement))
    finally:
        engine.dispose()


def _with_database(url: str, database: str) -> str:
    return make_url(url).set(database=database).render_as_string(hide_password=False)


@pytest.hookimpl(optionalhook=True)
def pytest_configure_node(node: Any) -> None:
    """xdist's controller, before starting a worker: the shared server (started and its
    template migrated on the first call), and a fresh database for this worker."""
    config = node.config
    shared: PostgresContainer | None = config.stash.get(_SHARED_KEY, None)
    if shared is None:
        shared = _new_postgres()
        shared.start()
        config.stash[_SHARED_KEY] = shared
        base = shared.get_connection_url()
        _admin_sql(base, f'CREATE DATABASE "{TEMPLATE_DB}"')
        run_migrations(_with_database(base, TEMPLATE_DB))
    base = shared.get_connection_url()
    name = f"finpanel_{node.gateway.id}"
    # A worker xdist restarts keeps its id: its database starts afresh.
    _admin_sql(
        base,
        f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)',
        f'CREATE DATABASE "{name}" TEMPLATE "{TEMPLATE_DB}"',
    )
    node.workerinput[SHARED_PG] = {
        "url": _with_database(base, name),
        "container_id": shared.get_wrapped_container().id,
    }


def pytest_unconfigure(config: pytest.Config) -> None:
    shared = config.stash.get(_SHARED_KEY, None)
    if shared is not None:
        shared.stop()


_SHARED_KEY = pytest.StashKey[PostgresContainer]()


class _SharedContainer:
    """A worker's stand-in for the controller's container: what the tests ask of one."""

    def __init__(self, container_id: str) -> None:
        self.container_id = container_id

    def get_wrapped_container(self) -> Any:
        return docker.from_env().containers.get(self.container_id)


def _shared(config: pytest.Config) -> dict[str, str] | None:
    workerinput = getattr(config, "workerinput", None)
    return None if workerinput is None else workerinput.get(SHARED_PG)


@pytest.fixture(scope="session")
def pg_container(request: pytest.FixtureRequest) -> Iterator[Any]:
    """The test server: the controller's, under xdist; else one of this session's own."""
    shared = _shared(request.config)
    if shared is not None:
        yield _SharedContainer(shared["container_id"])
        return
    with _new_postgres() as pg:
        yield pg


@pytest.fixture(scope="session")
def pg_url(request: pytest.FixtureRequest, pg_container: Any) -> str:
    shared = _shared(request.config)
    if shared is not None:
        return shared["url"]  # copied from the migrated template
    url: str = pg_container.get_connection_url()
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
                "truncate tracker, utility_month, net_worth_value, net_worth_item, "
                "exchange_connection, "
                "instrument_logo, "
                "instrument_sector, "
                "investment_month_close, "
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


async def enable_totp(app: FastAPI, user_id: Any, secret: str = TOTP_SECRET) -> None:
    """Give a user 2FA with `secret`, as a confirmed enrolment would (no recovery codes)."""
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        dk = await app.state.data_keys.get(s)
        u.totp_secret_encrypted = crypto.encrypt(
            dk, secret.encode(), auth_service._TOTP_AAD + str(u.id).encode()
        )
        u.totp_enabled = True
        u.totp_last_counter = None
        await s.commit()


async def totp_code(app: FastAPI, user_id: Any, secret: str = TOTP_SECRET) -> str:
    """A code the user's next 2FA step accepts: this time step's, or the next one when this
    one was spent already (a code is good once)."""
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        last = u.totp_last_counter
    now = int(time.time()) // 30
    step = now if last is None or last < now else last + 1
    assert step <= now + 1, "three 2FA sign-ins in one 30 s step: the next code isn't valid yet"
    return pyotp.TOTP(secret).at(step * 30)


async def login(
    app: FastAPI, client: httpx.AsyncClient, user_id: Any, password: str = PASSWORD
) -> httpx.Response:
    """Sign in through the API, password then 2FA code, as a person does."""
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        username = u.username
    r = await client.post("/api/v1/auth/login", json={"username": username, "password": password})
    assert r.status_code == 200 and r.json() == {"status": "totp_required"}, r.text
    return await client.post("/api/v1/auth/totp", json={"code": await totp_code(app, user_id)})


async def sign_in(app: FastAPI, client: httpx.AsyncClient, user_id: Any) -> str:
    """Open a session for the user straight from the service and put its cookie on the client;
    returns the session's CSRF token."""
    async with app.state.session_factory() as s:
        u = await s.get(User, user_id)
        assert u is not None
        created = await auth_service.create_session(
            s, u, None, None, app.state.settings, app.state.data_keys
        )
        await s.commit()
    client.cookies.set(SESSION_COOKIE, created.token)
    return created.csrf_token


@pytest.fixture
async def user(app: FastAPI, household: Household) -> User:
    async with app.state.session_factory() as s:
        u = await create_user(s, household.id, "dave", PASSWORD)
        await s.commit()
    await enable_totp(app, u.id)
    async with app.state.session_factory() as s:
        found = await s.get(User, u.id)
        assert found is not None
        return found


@pytest.fixture
async def user_without_2fa(app: FastAPI, household: Household) -> User:
    """A person yet to set up 2FA: their session reaches the sign-in routes only."""
    async with app.state.session_factory() as s:
        u = await create_user(s, household.id, "dave", PASSWORD)
        await s.commit()
        await s.refresh(u)
        return u


@pytest.fixture
async def logged_in(app: FastAPI, client: httpx.AsyncClient, user: User) -> httpx.AsyncClient:
    await sign_in(app, client, user.id)
    return client
