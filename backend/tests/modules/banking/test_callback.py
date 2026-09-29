from __future__ import annotations

import asyncio
from dataclasses import replace

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core import crypto
from finpanel.core.audit import AuditLog
from finpanel.modules.banking.deps import build_provider as real_build_provider
from finpanel.modules.banking.jobs import JOB_NAME
from finpanel.modules.banking.models import Account, BankAuthorization, BankConnection
from finpanel.modules.banking.provider import (
    ProviderConsentError,
    ProviderSession,
    ProviderUnavailable,
)
from finpanel.modules.jobs.models import JobRun
from tests.modules.banking.conftest import ACCOUNT_ONE, FakeBankProvider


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


async def test_a_successful_callback_enqueues_exactly_one_sync_job(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    """New accounts have `last_synced_at IS NULL`, but the hourly sweep could leave them
    waiting up to an hour. Enqueueing here is what makes the first sync start within seconds.
    """
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state})
    async with app.state.session_factory() as s:
        runs = (await s.execute(select(JobRun).where(JobRun.job_name == JOB_NAME))).scalars().all()
    assert len(runs) == 1
    assert runs[0].status == "queued"
    assert runs[0].payload == {}


async def test_a_failed_callback_does_not_enqueue_a_sync_job(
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
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state})
    async with app.state.session_factory() as s:
        runs = (await s.execute(select(JobRun).where(JobRun.job_name == JOB_NAME))).scalars().all()
    assert runs == []


async def test_a_successful_callback_records_the_client_ip_on_the_audit_row(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    """`banking.connected` is the only event with `actor_user_id=None`, written from the
    branch's only public route - so `client_ip(request)` is the one way to attach it to
    anything at all.
    """
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get(
            "/api/v1/banking/callback",
            params={"code": "code-1", "state": state},
            headers={"X-Real-IP": "10.0.0.9"},
        )
    async with app.state.session_factory() as s:
        row = (
            await s.execute(select(AuditLog).where(AuditLog.action == "banking.connected"))
        ).scalar_one()
    assert str(row.ip) == "10.0.0.9"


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


async def test_a_consent_failure_redirects_with_consent_failed(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
) -> None:
    state = await _start(banking_client, csrf_token)
    provider.raise_on["create_session"] = ProviderConsentError("consent expired at the bank")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        r = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert r.headers["location"] == "/admin/accounts?banking_error=consent_failed"


async def test_an_unconfigured_provider_redirects_with_not_configured(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`banking_client` fakes `build_provider` so other tests never touch the network; here we
    undo that one patch so the callback hits the real (unconfigured, in tests) settings path.
    """
    state = await _start(banking_client, csrf_token)
    monkeypatch.setattr("finpanel.modules.banking.router.build_provider", real_build_provider)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        r = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert r.headers["location"] == "/admin/accounts?banking_error=not_configured"


async def test_a_provider_failure_leaves_the_state_usable_for_a_retry(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
) -> None:
    """A failed exchange rolls the consumption back on purpose (see `_consume_state`'s
    docstring): the provider's code is already spent, but the state is not, so the household
    can retry inside the ten-minute window instead of restarting the whole flow.
    """
    state = await _start(banking_client, csrf_token)
    provider.raise_on["create_session"] = ProviderUnavailable("bank is down")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        first = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert first.headers["location"] == "/admin/accounts?banking_error=provider_unavailable"

    provider.raise_on.pop("create_session", None)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        second = await anonymous.get(
            "/api/v1/banking/callback", params={"code": "code-1", "state": state}
        )
    assert "connected=" in second.headers["location"]
    async with app.state.session_factory() as s:
        connections = (await s.execute(select(BankConnection))).scalars().all()
    assert len(connections) == 1


async def test_the_provider_is_closed_after_a_successful_callback(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state})
    assert provider.closed is True


async def test_the_provider_is_closed_after_a_provider_failure(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    state = await _start(banking_client, csrf_token)
    provider.raise_on["create_session"] = ProviderUnavailable("bank is down")
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state})
    assert provider.closed is True


async def test_two_hashless_accounts_in_one_session_each_get_their_own_row(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """A missing hash must never be treated as a matchable identity, or the second of two
    hash-less accounts in the same consent would be read back as a duplicate of the first
    (already flushed by SQLAlchemy's autoflush) and silently merged into one row.
    """
    account_a = replace(ACCOUNT_ONE, uid="uid-a", identification_hash="", iban="PT-A", name="A")
    account_b = replace(ACCOUNT_ONE, uid="uid-b", identification_hash="", iban="PT-B", name="B")
    provider.session = ProviderSession(
        session_id="sess-1", accounts=(account_a, account_b), valid_until=None
    )
    state = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state})
    async with app.state.session_factory() as s:
        accounts = (await s.execute(select(Account))).scalars().all()
    assert len(accounts) == 2
    assert {a.provider_uid for a in accounts} == {"uid-a", "uid-b"}
    assert all(a.identification_hash is None for a in accounts)


async def test_a_hashless_account_from_another_connection_does_not_rebind(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """A hash-less account from an unrelated consent must never match one from an earlier
    consent: doing so would repoint it onto the wrong bank connection, overwriting its IBAN
    and provider identity while keeping its (now mismatched) transaction history.
    """
    account_a = replace(ACCOUNT_ONE, uid="uid-a", identification_hash="", iban="PT-A")
    provider.session = ProviderSession(session_id="sess-1", accounts=(account_a,), valid_until=None)
    state1 = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state1})
    async with app.state.session_factory() as s:
        first = (await s.execute(select(Account))).scalar_one()
        first_id, first_connection_id, first_iban = first.id, first.connection_id, first.iban

    account_b = replace(ACCOUNT_ONE, uid="uid-b", identification_hash="", iban="PT-B")
    provider.session = ProviderSession(session_id="sess-2", accounts=(account_b,), valid_until=None)
    state2 = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-2", "state": state2})

    async with app.state.session_factory() as s:
        accounts = (await s.execute(select(Account))).scalars().all()
        refreshed_first = await s.get(Account, first_id)
    assert len(accounts) == 2
    assert refreshed_first is not None
    assert refreshed_first.connection_id == first_connection_id
    assert refreshed_first.iban == first_iban


async def test_a_hash_bearing_account_still_rebinds_on_reconnect(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """Guards the existing, still-wanted behaviour: an account the provider *can* identify
    keeps rebinding onto a fresh consent instead of duplicating, which is what makes
    reconnecting preserve history rather than importing everything twice.
    """
    state1 = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-1", "state": state1})
    async with app.state.session_factory() as s:
        first = (await s.execute(select(Account))).scalar_one()
        first_id, first_connection_id = first.id, first.connection_id

    provider.session = ProviderSession(
        session_id="sess-2",
        accounts=(replace(ACCOUNT_ONE, iban="PT50000000000000000000099"),),
        valid_until=None,
    )
    state2 = await _start(banking_client, csrf_token)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "code-2", "state": state2})

    async with app.state.session_factory() as s:
        accounts = (await s.execute(select(Account))).scalars().all()
    assert len(accounts) == 1
    rebound = accounts[0]
    assert rebound.id == first_id
    assert rebound.connection_id != first_connection_id
    assert rebound.iban == "PT50000000000000000000099"
