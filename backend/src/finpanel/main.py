from __future__ import annotations

import secrets
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import APIRouter, Depends, FastAPI, Request
from fastapi.openapi.utils import get_openapi
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel import __version__
from finpanel.core import bootstrap_token, master_key
from finpanel.core.config import get_settings
from finpanel.core.db import get_session, make_engine, make_session_factory
from finpanel.core.errors import install_error_handlers
from finpanel.core.hosts import HostCheckMiddleware
from finpanel.core.logging import RequestIdMiddleware, configure_logging
from finpanel.core.models_registry import import_all_models
from finpanel.core.registry import settings_registry
from finpanel.core.security import (
    RateLimiter,
    RateLimitMiddleware,
    SecurityHeadersMiddleware,
    by_client_ip,
    client_ip,
)
from finpanel.modules.auth.upload_guard import SignedInUploadGuard
from finpanel.modules.backup import descriptors as backup_descriptors
from finpanel.modules.backup import guard as backup_guard
from finpanel.modules.backup import restore as backup_restore
from finpanel.modules.backup import startup as backup_startup
from finpanel.modules.banking import descriptors as banking_descriptors
from finpanel.modules.banking import jobs as banking_jobs
from finpanel.modules.banking.descriptors import register_probes as register_banking_probes
from finpanel.modules.banking.service import CALLBACK_RATE_PER_MINUTE
from finpanel.modules.expenses import descriptors as expenses_descriptors
from finpanel.modules.expenses.websearch import RATE_PER_MINUTE as WEB_SEARCH_RATE_PER_MINUTE
from finpanel.modules.gdrive import descriptors as gdrive_descriptors
from finpanel.modules.investments import descriptors as investments_descriptors
from finpanel.modules.investments.exchange.service import (
    CONNECT_PATH as KRAKEN_CONNECT_PATH,
)
from finpanel.modules.investments.exchange.service import (
    CONNECT_RATE_PER_HOUR as KRAKEN_CONNECT_RATE_PER_HOUR,
)
from finpanel.modules.investments.importers.service import (
    RATE_PER_HOUR as INVESTMENTS_IMPORT_RATE_PER_HOUR,
)
from finpanel.modules.investments.service import (
    SEARCH_RATE_PER_MINUTE as INVESTMENTS_SEARCH_RATE_PER_MINUTE,
)
from finpanel.modules.plan import descriptors as plan_descriptors
from finpanel.modules.settings.descriptors import register_all
from finpanel.modules.settings.service import DataKeyProvider
from finpanel.modules.trackers import descriptors as trackers_descriptors
from finpanel.worker import maintenance

# The one route under /auth/ that skips the sign-in limit, for GET only: every page load reads it.
SESSION_READ = "/api/v1/auth/session"
# Bodies of several MB: the session and CSRF token are checked before they are read
# (modules/auth/upload_guard.py). nginx's own limits for them are in deploy/nginx.
UPLOAD_PATHS = frozenset(
    {
        "/api/v1/expenses/import/preview",
        "/api/v1/utilities/import/preview",
        "/api/v1/investments/imports/xtb/preview",
        "/api/v1/investments/imports/degiro/preview",
        "/api/v1/investments/imports/commit",
    }
)

# The API gets every model imported transitively today (routers -> services -> models), but
# relying on that is exactly the fragility that let the worker miss `household.models` and
# crash on first real bank sync (see core/models_registry.py). Import explicitly and up
# front so the API's behaviour does not depend on which router happens to import what.
import_all_models()
# Idempotent: the test suite calls create_app() many times, and register() raises on a
# duplicate key, so only populate the registry the first time this module is imported.
if not settings_registry.all():
    register_all(settings_registry)
# register_probe() overwrites rather than raising, so this runs unconditionally, unlike the
# guard above: re-importing this module in tests must not silently drop the probe.
register_banking_probes(settings_registry)
# register() is itself idempotent, so the API and the worker entrypoint can both call it
# without risk of a duplicate-job-name error.
maintenance.register()
banking_jobs.register()
banking_descriptors.register()
expenses_descriptors.register()
plan_descriptors.register()
backup_descriptors.register()
gdrive_descriptors.register()
investments_descriptors.register()
trackers_descriptors.register()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    configure_logging(settings.log_level)
    engine = make_engine(settings.database_url.get_secret_value())
    app.state.settings = settings
    # Random per api process: after a restore, the restarting page waits for /ready to answer
    # with another one.
    app.state.boot_id = secrets.token_hex(8)
    # A restore belongs to the process that ran it: at a start none is running. Put right what
    # one cut short left (the live database, a staged key) before serving, and before the
    # master key is read: a staged key may become it (modules/backup/startup.py).
    await backup_startup.recover(settings)
    app.state.engine = engine
    app.state.session_factory = make_session_factory(engine)
    # First start with nothing configured generates the key (see core/master_key.py); the
    # setup wizard then shows it once, which is why its source is kept on app.state.
    mk = master_key.resolve(settings, create=True)
    app.state.master_key = mk
    app.state.data_keys = DataKeyProvider(mk.key)
    # The worker's restore flag comes down once this key opens the live data: a
    # restart_required restore waits for exactly that start. Then scratch databases and loader
    # roles go, and the database a restore replaced, once this key opens the live one.
    await backup_startup.settle_flag(settings, mk.key)
    await backup_restore.drop_leftovers(settings.database_url.get_secret_value(), mk.key)
    # Bootstrap is gated by a token so the first visitor cannot claim the instance. The token
    # is generated here when the operator did not choose one, and shown in the api log for as
    # long as there is no login (bypassing the redaction filter on purpose: this is the one
    # secret the operator must read from the log).
    from finpanel.modules.household.service import has_users

    token = bootstrap_token.resolve(settings)
    app.state.bootstrap_token = token
    async with app.state.session_factory() as session:
        if not await has_users(session):
            print(bootstrap_token.announce(token, settings.public_url), file=sys.stderr, flush=True)
    yield
    await engine.dispose()


class ReadyOut(BaseModel):
    status: str
    database: str
    version: str
    # Random per api process: the restarting page waits for a new one.
    boot_id: str


def _system_router() -> APIRouter:
    r = APIRouter(tags=["system"])

    @r.get("/health")
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @r.get("/ready", response_model=ReadyOut)
    async def ready(request: Request, session: AsyncSession = Depends(get_session)) -> ReadyOut:
        await session.execute(text("select 1"))
        return ReadyOut(
            status="ok", database="ok", version=__version__, boot_id=request.app.state.boot_id
        )

    return r


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(
        title="finpanel",
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if settings.is_dev else None,
        redoc_url=None,
        openapi_url="/openapi.json" if settings.is_dev else None,
    )
    install_error_handlers(app)
    # Starlette applies the last-added middleware first (outermost), so adding in this
    # order makes the request flow SecurityHeaders -> RequestId -> RateLimit -> routes,
    # and the response flow the reverse: every response (429s, 500s included) picks up
    # a request id and security headers before it leaves the app.
    # Innermost: the restore routes' checks run before their body is read, after the rate
    # limits, and their refusals still get a request id and the security headers.
    app.add_middleware(backup_guard.RestoreGuard)
    # Likewise for the large imports: a stranger's upload is refused before it is read.
    app.add_middleware(SignedInUploadGuard, paths=UPLOAD_PATHS)
    app.add_middleware(
        RateLimitMiddleware,
        rules=[
            # Sign-in, TOTP and everything else under /auth/ share this strict limit. Reading the
            # session checks no password or code (only the session cookie) and is what each page
            # load does first, so it takes only the catch-all limit: reloads and several tabs
            # never lock sign-in out.
            (
                lambda r: (
                    r.url.path.startswith("/api/v1/auth/")
                    and not (r.method == "GET" and r.url.path == SESSION_READ)
                ),
                lambda r: client_ip(r) or "unknown",
                RateLimiter(settings.rate_limit_auth_per_minute),
            ),
            (
                lambda r: r.url.path == "/api/v1/setup/bootstrap",
                lambda r: client_ip(r) or "unknown",
                RateLimiter(5),
            ),
            # /setup/restore is public: its own rule, an hour long, counted before its token is
            # checked. Admin's restore is limited per person in backup/guard.py, once its
            # session and CSRF pass.
            (
                lambda r: r.url.path == backup_guard.SETUP_PATH,
                lambda r: client_ip(r) or "unknown",
                RateLimiter(backup_restore.RESTORE_RATE_PER_HOUR, 3600),
            ),
            (
                lambda r: r.url.path == "/api/v1/banking/callback",
                lambda r: client_ip(r) or "unknown",
                RateLimiter(CALLBACK_RATE_PER_MINUTE),
            ),
            (
                lambda r: (
                    r.url.path.startswith("/api/v1/transactions/")
                    and r.url.path.endswith("/web-search")
                ),
                by_client_ip,
                RateLimiter(WEB_SEARCH_RATE_PER_MINUTE),
            ),
            # Each listing search asks Yahoo and CoinGecko.
            (
                lambda r: r.url.path == "/api/v1/investments/search",
                by_client_ip,
                RateLimiter(INVESTMENTS_SEARCH_RATE_PER_MINUTE),
            ),
            # A broker import's preview parses up to 10 MB and asks Yahoo about each line; its
            # commit writes thousands of rows. Per client, before the session exists (Ruling 12).
            (
                lambda r: r.url.path.startswith("/api/v1/investments/imports/"),
                by_client_ip,
                RateLimiter(INVESTMENTS_IMPORT_RATE_PER_HOUR, 3600),
            ),
            # Connecting Kraken, or replacing its key, hands a credential to Kraken: a few tries an
            # hour per client, the two together.
            (
                lambda r: (
                    (r.method == "POST" and r.url.path == KRAKEN_CONNECT_PATH)
                    or (r.method == "PUT" and r.url.path.startswith(KRAKEN_CONNECT_PATH + "/"))
                ),
                by_client_ip,
                RateLimiter(KRAKEN_CONNECT_RATE_PER_HOUR, 3600),
            ),
            (
                lambda r: r.url.path.startswith("/api/v1/"),
                by_client_ip,
                RateLimiter(settings.rate_limit_api_per_minute),
            ),
        ],
    )
    # Outside the rate limits and the restore guard: an unknown name is turned away first.
    app.add_middleware(
        HostCheckMiddleware,
        public_url=settings.public_url,
        allowed_hosts=settings.allowed_hosts,
    )
    app.add_middleware(RequestIdMiddleware)
    app.add_middleware(SecurityHeadersMiddleware)

    api = APIRouter(prefix="/api/v1")
    api.include_router(_system_router())
    _include_module_routers(api)
    app.include_router(api)

    def _openapi() -> dict[str, Any]:
        if app.openapi_schema:
            return app.openapi_schema
        schema = get_openapi(title=app.title, version=app.version, routes=app.routes)
        prefix = "/api/v1"
        schema["servers"] = [{"url": prefix}]
        # The API is mounted under one fixed prefix on a single app (no root_path split),
        # so FastAPI's default openapi() bakes that prefix into every path. Strip it back
        # out here and record it as `servers` instead, so the document - and the client
        # generated from it - describe paths relative to the API root the client already
        # configures as its baseUrl.
        schema["paths"] = {
            (p[len(prefix) :] if p.startswith(prefix + "/") else p): v
            for p, v in schema["paths"].items()
        }
        app.openapi_schema = schema
        return schema

    app.openapi = _openapi  # type: ignore[method-assign]
    return app


def _include_module_routers(api: APIRouter) -> None:
    """Each module appends itself here as it is implemented (Tasks 5-10)."""
    from finpanel.core.audit_router import router as audit_router
    from finpanel.modules.auth.people_router import router as people_router
    from finpanel.modules.auth.router import router as auth_router
    from finpanel.modules.backup.restore_router import router as restore_router
    from finpanel.modules.backup.router import router as backup_router
    from finpanel.modules.banking.accounts_router import router as accounts_router
    from finpanel.modules.banking.router import router as banking_router
    from finpanel.modules.categories.router import router as categories_router
    from finpanel.modules.expenses.expenses_router import router as expenses_router
    from finpanel.modules.expenses.router import router as transactions_router
    from finpanel.modules.expenses.rules_router import router as rules_router
    from finpanel.modules.gdrive.router import router as gdrive_router
    from finpanel.modules.household.router import router as household_router
    from finpanel.modules.investments.router import router as investments_router
    from finpanel.modules.jobs.router import router as jobs_router
    from finpanel.modules.networth.router import router as networth_router
    from finpanel.modules.plan.router import router as plan_router
    from finpanel.modules.settings.router import router as settings_router
    from finpanel.modules.trackers.router import router as trackers_router
    from finpanel.modules.utilities.router import router as utilities_router

    api.include_router(auth_router)
    api.include_router(people_router)
    api.include_router(household_router)
    api.include_router(categories_router)
    api.include_router(settings_router)
    api.include_router(audit_router)
    api.include_router(jobs_router)
    api.include_router(backup_router)
    api.include_router(restore_router)
    api.include_router(gdrive_router)
    api.include_router(banking_router)
    api.include_router(accounts_router)
    api.include_router(transactions_router)
    api.include_router(rules_router)
    api.include_router(expenses_router)
    api.include_router(plan_router)
    api.include_router(investments_router)
    api.include_router(networth_router)
    api.include_router(utilities_router)
    api.include_router(trackers_router)
