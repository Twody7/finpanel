from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from finpanel.modules.auth.models import User
from finpanel.modules.banking.models import BankAuthorization
from finpanel.modules.banking.provider import (
    ProviderMisconfigured,
    ProviderRateLimited,
    ProviderRedirectNotAllowed,
    ProviderUnavailable,
)
from tests.conftest import login
from tests.modules.banking.conftest import FakeBankProvider


async def test_banks_are_listed_for_a_country(banking_client: httpx.AsyncClient) -> None:
    r = await banking_client.get("/api/v1/banking/banks", params={"country": "PT"})
    assert r.status_code == 200
    (bank,) = r.json()
    assert bank["name"] == "Mock ASPSP" and bank["country"] == "PT"
    assert "logo" not in bank
    # Days, not the seconds the provider reports.
    assert bank["max_consent_days"] == 180


async def test_the_callback_url_comes_from_the_configured_public_url(
    banking_client: httpx.AsyncClient,
) -> None:
    # The conftest sets FINPANEL_PUBLIC_URL=http://testserver. The operator registers this
    # exact string with Enable Banking, so it must not be derived from the request's host.
    r = await banking_client.get("/api/v1/banking/callback-url")
    assert r.json() == {"url": "http://testserver/api/v1/banking/callback"}


async def test_starting_an_authorization_stores_only_a_hash_of_the_state(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
) -> None:
    r = await banking_client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf_token},
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    assert r.status_code == 201
    url = r.json()["url"]
    assert url.startswith("https://bank.example/auth?state=")
    state = url.split("state=")[1]

    (request,) = provider.started
    assert request.state == state
    assert request.redirect_url == "http://testserver/api/v1/banking/callback"

    factory: async_sessionmaker = app.state.session_factory
    async with factory() as s:
        row = (await s.execute(select(BankAuthorization))).scalar_one()
    # The raw token is never persisted, only its digest.
    assert row.state_hash == hashlib.sha256(state.encode()).hexdigest()
    assert state not in row.state_hash
    assert row.consumed_at is None
    # The bank's maximum consent validity (Mock ASPSP reports 180 days) less an hour: there is
    # no shorter option to choose, so this is the only value the row can hold.
    asked = row.requested_valid_until - row.created_at
    assert asked == pytest.approx(timedelta(days=180, hours=-1), abs=timedelta(seconds=30))
    # Ten minutes, with a wide tolerance on purpose: expires_at is computed from Python's
    # clock while created_at is Postgres's func.now() (transaction start), so the difference
    # carries scheduling and transaction latency. The window still catches the error this
    # assertion exists for — a wrong unit, minutes for seconds or 600 for 600000.
    assert (row.expires_at - row.created_at).total_seconds() == pytest.approx(600, abs=30)


async def test_the_consent_asked_for_stops_short_of_the_banks_maximum(
    banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """Enable Banking refuses a `valid_until` past the bank's maximum, measured on its own
    clock. Asking for the exact maximum left only the request's latency as slack, so a host
    clock a second ahead failed every connection with WRONG_REQUEST_PARAMETERS."""
    before = datetime.now(UTC)
    r = await banking_client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf_token},
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    after = datetime.now(UTC)
    assert r.status_code == 201
    (request,) = provider.started
    maximum = timedelta(days=180)
    # A clock up to an hour ahead still lands inside the bank's maximum.
    assert before + maximum - timedelta(hours=1) <= request.valid_until
    assert request.valid_until <= after + maximum - timedelta(hours=1)


async def test_an_unknown_bank_is_a_404(banking_client: httpx.AsyncClient, csrf_token: str) -> None:
    r = await banking_client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf_token},
        json={"aspsp_name": "Nope Bank", "aspsp_country": "PT", "psu_type": "personal"},
    )
    assert r.status_code == 404


async def test_provider_failures_become_the_documented_statuses(
    banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    provider.raise_on["list_banks"] = ProviderRateLimited(30)
    r = await banking_client.get("/api/v1/banking/banks", params={"country": "PT"})
    assert r.status_code == 429 and r.headers["Retry-After"] == "30"

    provider.raise_on["list_banks"] = ProviderUnavailable("down")
    r = await banking_client.get("/api/v1/banking/banks", params={"country": "PT"})
    assert r.status_code == 502


async def test_a_refused_callback_names_the_address_to_allow(
    banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """Not a 502: the bank is fine, the application's allowed redirect URLs are not.

    The answer says which exact address to add, in the detail and as its own field, under a
    problem type of its own so the page can show a dedicated message.
    """
    provider.raise_on["start_authorization"] = ProviderRedirectNotAllowed("refused")
    r = await banking_client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf_token},
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["type"].endswith("/redirect-not-allowed")
    callback = "http://testserver/api/v1/banking/callback"
    assert body["callback_url"] == callback
    assert callback in body["detail"] and "Allowed redirect URLs" in body["detail"]


async def test_another_configuration_refusal_is_a_409_naming_the_code(
    banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    provider.raise_on["start_authorization"] = ProviderMisconfigured("WRONG_REQUEST_PARAMETERS")
    r = await banking_client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf_token},
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["type"].endswith("/provider-misconfigured")
    assert body["detail"] == "Enable Banking answered WRONG_REQUEST_PARAMETERS."


async def test_every_banking_route_needs_a_session_and_mutations_need_csrf(
    app: FastAPI, client: httpx.AsyncClient, user: User
) -> None:
    # `banking_client` is not used here: it is built from `logged_in`, which logs `client`
    # itself in as a side effect of fixture setup, so by the time the test body runs there is
    # no way to observe `client` unauthenticated through it. A plain login on `client` keeps
    # both halves of the name true in one test, in the order they actually happen.
    r = await client.get("/api/v1/banking/banks", params={"country": "PT"})
    assert r.status_code == 401

    assert (await login(app, client, user.id)).status_code == 200

    # Logged in now, but no CSRF header at all.
    r = await client.post(
        "/api/v1/banking/authorizations",
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    assert r.status_code == 403
