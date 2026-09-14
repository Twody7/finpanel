from __future__ import annotations

import asyncio

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core import crypto
from finpanel.modules.banking.models import Account, BankAuthorization, BankConnection
from finpanel.modules.banking.provider import ProviderUnavailable
from tests.modules.banking.conftest import FakeBankProvider


async def _start(client: httpx.AsyncClient, csrf: str) -> str:
    """Begin an authorisation and return the raw state token from the provider URL."""
    r = await client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf},
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    assert r.status_code == 201
    return str(r.json()["url"]).split("state=")[1]


async def test_a_good_callback_creates_a_connection_and_its_accounts(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    state = await _start(banking_client, csrf_token)
    # No cookies: the redirect back from a bank is cross-site and SameSite=Strict strips them.
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        r = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert r.status_code == 303
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        account = (await s.execute(select(Account))).scalar_one()
        auth = (await s.execute(select(BankAuthorization))).scalar_one()
    assert r.headers["location"] == f"/admin/accounts?connected={conn.id}"
    assert conn.status == "active" and conn.aspsp_name == "Mock ASPSP"
    # The session id is a bearer credential for this household's bank data, so the
    # plaintext must not be sitting in the column. Decryption is asserted in the next test.
    assert b"sess-1" not in conn.session_id_encrypted
    assert account.kind == "bank" and account.provider_uid == "uid-1"
    assert account.identification_hash == "hash-1" and account.currency == "EUR"
    assert account.display_name == "Conta a ordem"
    assert auth.consumed_at is not None


async def test_the_encrypted_session_id_round_trips_under_the_data_key(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state})
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        key = await app.state.data_keys.get(s)
    plain = crypto.decrypt(key, conn.session_id_encrypted, b"bank_connection:session_id")
    assert plain == b"sess-1"


@pytest.mark.parametrize(
    ("state_value", "expected_code"),
    [("totally-unknown", "state_invalid"), ("", "state_invalid")],
)
async def test_an_unknown_state_is_refused(
    app: FastAPI, state_value: str, expected_code: str
) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        r = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "c", "state": state_value}
        )
    assert r.status_code == 303
    assert r.headers["location"] == f"/admin/accounts?banking_error={expected_code}"


async def test_a_state_cannot_be_used_twice(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        first = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
        second = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert "connected=" in first.headers["location"]
    assert second.headers["location"] == "/admin/accounts?banking_error=state_used"
    async with app.state.session_factory() as s:
        connections = (await s.execute(select(BankConnection))).scalars().all()
    assert len(connections) == 1


async def test_two_simultaneous_callbacks_cannot_both_succeed(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    """The sequential case above proves replay is refused; this proves the race is refused.

    Both requests reach the consuming `UPDATE` while the state is still unconsumed, which is
    exactly the window a read-then-write implementation would get wrong.
    """
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        results = await asyncio.gather(
            anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state}),
            anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state}),
        )
    locations = [r.headers["location"] for r in results]
    assert sum(1 for loc in locations if "connected=" in loc) == 1
    assert sum(1 for loc in locations if loc.endswith("banking_error=state_used")) == 1
    async with app.state.session_factory() as s:
        connections = (await s.execute(select(BankConnection))).scalars().all()
    assert len(connections) == 1


async def test_an_expired_state_is_refused(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    from datetime import UTC, datetime, timedelta

    state = await _start(banking_client, csrf_token)
    async with app.state.session_factory() as s:
        row = (await s.execute(select(BankAuthorization))).scalar_one()
        row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        await s.commit()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        r = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert r.headers["location"] == "/admin/accounts?banking_error=state_expired"


async def test_a_provider_failure_redirects_with_a_code_and_leaks_nothing(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
) -> None:
    state = await _start(banking_client, csrf_token)
    provider.raise_on["create_session"] = ProviderUnavailable("bank is down")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        r = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    location = r.headers["location"]
    assert location == "/admin/accounts?banking_error=provider_unavailable"
    # No personal data and no provider text in the query string.
    assert "bank is down" not in location and "code-1" not in location


async def test_the_callback_is_rate_limited(app: FastAPI) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        statuses = [
            (
                await anonymous.get("/api/v1/banking/callback", params={"code": "c", "state": "x"})
            ).status_code
            for _ in range(12)
        ]
    assert 429 in statuses
