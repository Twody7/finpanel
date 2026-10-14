from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.audit import AuditLog
from finpanel.core.errors import NotFound
from finpanel.modules.banking import service
from finpanel.modules.banking.models import Account, BankConnection, BankTransaction
from finpanel.modules.banking.provider import (
    ProviderAccount,
    ProviderRedirectNotAllowed,
    ProviderSession,
    ProviderUnavailable,
)
from tests.modules.banking.conftest import ACCOUNT_ONE, FakeBankProvider


async def _connect(app: FastAPI, client: httpx.AsyncClient, csrf: str) -> str:
    r = await client.post(
        "/api/v1/banking/authorizations",
        headers={"X-CSRF-Token": csrf},
        json={"aspsp_name": "Mock ASPSP", "aspsp_country": "PT", "psu_type": "personal"},
    )
    state = str(r.json()["url"]).split("state=")[1]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        done = await anonymous.get("/api/v1/banking/callback", params={"code": "c", "state": state})
    return done.headers["location"].split("connected=")[1]


async def test_connections_list_carries_status_expiry_and_account_count(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    (row,) = (await banking_client.get("/api/v1/banking/connections")).json()
    assert row["id"] == connection_id
    assert row["aspsp_name"] == "Mock ASPSP" and row["status"] == "active"
    assert row["account_count"] == 1 and row["valid_until"] is not None


async def test_reconnect_rebinds_accounts_by_hash_and_keeps_their_history(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    first_id = await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        account = (await s.execute(select(Account))).scalar_one()
        account.display_name = "Household current"
        account.in_expenses = False
        s.add(
            BankTransaction(
                household_id=account.household_id,
                account_id=account.id,
                dedupe_key="tx-1",
                amount=Decimal("-5.0000"),
                currency="EUR",
                status="booked",
                effective_date=datetime.now(UTC).date(),
                last_seen_at=datetime.now(UTC),
                raw={},
            )
        )
        await s.commit()
        account_id = account.id

    # The bank issues a brand new session and a new provider uid, but the identification
    # hash is stable — that is what makes this a reconnect rather than a second account.
    provider.session = ProviderSession(
        session_id="sess-2",
        accounts=(
            ProviderAccount(
                uid="uid-1-new",
                identification_hash=ACCOUNT_ONE.identification_hash,
                iban=ACCOUNT_ONE.iban,
                name=ACCOUNT_ONE.name,
                product=ACCOUNT_ONE.product,
                currency="EUR",
            ),
        ),
        valid_until=None,
    )
    r = await banking_client.post(
        f"/api/v1/banking/connections/{first_id}/reconnect",
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 201
    state = str(r.json()["url"]).split("state=")[1]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver"
    ) as anonymous:
        await anonymous.get("/api/v1/banking/callback", params={"code": "c", "state": state})

    async with app.state.session_factory() as s:
        accounts = (await s.execute(select(Account))).scalars().all()
        old = await s.get(BankConnection, uuid.UUID(first_id))
        transactions = (await s.execute(select(BankTransaction))).scalars().all()
    # One account, not two: history and the household's chosen name both survive.
    assert len(accounts) == 1
    assert accounts[0].id == account_id and accounts[0].display_name == "Household current"
    # The household's choice to keep it out of Expenses survives the new consent too.
    assert accounts[0].in_expenses is False
    assert accounts[0].provider_uid == "uid-1-new"
    assert str(accounts[0].connection_id) != first_id
    assert old is not None and old.status == "revoked"
    assert len(transactions) == 1


async def test_removing_a_connection_closes_the_session_and_keeps_the_accounts(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 204
    # The provider session is closed with the decrypted id, not the ciphertext.
    assert provider.deleted == ["sess-1"]
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        accounts = (await s.execute(select(Account))).scalars().all()
    assert conn.status == "revoked"
    assert len(accounts) == 1  # history is kept; it just stops syncing


async def test_removal_succeeds_even_when_the_provider_refuses(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    provider.raise_on["delete_session"] = ProviderUnavailable("down")
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}", headers={"X-CSRF-Token": csrf_token}
    )
    # The user asked to disconnect. A provider outage must not leave them stuck with a
    # connection they cannot remove; the local state is what stops the syncing either way.
    assert r.status_code == 204
    async with app.state.session_factory() as s:
        assert (await s.execute(select(BankConnection))).scalar_one().status == "revoked"


async def test_disconnecting_keeps_the_accounts_and_shows_them_disconnected(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params={"delete_accounts": "false"},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 204
    (account,) = (await banking_client.get("/api/v1/accounts")).json()
    assert account["connection_status"] == "revoked"


async def test_disconnecting_with_delete_accounts_deletes_them_and_their_history(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        account = (await s.execute(select(Account))).scalar_one()
        s.add(
            BankTransaction(
                household_id=account.household_id,
                account_id=account.id,
                dedupe_key="k1",
                amount=Decimal("-1.00"),
                currency="EUR",
                status="booked",
                effective_date=datetime(2026, 9, 1, tzinfo=UTC).date(),
                raw={},
                last_seen_at=datetime.now(UTC),
            )
        )
        await s.commit()
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params={"delete_accounts": "true", "confirm_name": " mock aspsp "},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 204, r.text
    assert provider.deleted == ["sess-1"]
    async with app.state.session_factory() as s:
        assert (await s.execute(select(BankConnection))).scalar_one().status == "revoked"
        assert (await s.execute(select(Account))).scalars().all() == []
        assert (await s.execute(select(BankTransaction))).scalars().all() == []
        actions = [
            (a.action, a.metadata_)
            for a in (await s.execute(select(AuditLog).order_by(AuditLog.created_at))).scalars()
        ]
    assert ("banking.disconnected", {"aspsp": "Mock ASPSP", "accounts_deleted": 1}) in actions
    assert any(a == "account.deleted" for a, _ in actions)


@pytest.mark.parametrize(
    "params",
    [{"delete_accounts": "true"}, {"delete_accounts": "true", "confirm_name": "Other bank"}],
)
async def test_delete_accounts_without_the_banks_name_changes_nothing(
    app: FastAPI,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
    provider: FakeBankProvider,
    params: dict[str, str],
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params=params,
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 422, r.text
    assert provider.deleted == []
    async with app.state.session_factory() as s:
        assert (await s.execute(select(BankConnection))).scalar_one().status == "active"
        assert len((await s.execute(select(Account))).scalars().all()) == 1


async def test_delete_accounts_includes_archived_ones(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    (account,) = (await banking_client.get("/api/v1/accounts")).json()
    h = {"X-CSRF-Token": csrf_token}
    assert (
        await banking_client.post(f"/api/v1/accounts/{account['id']}/archive", headers=h)
    ).status_code == 204
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params={"delete_accounts": "true", "confirm_name": "Mock ASPSP"},
        headers=h,
    )
    assert r.status_code == 204, r.text
    async with app.state.session_factory() as s:
        assert (await s.execute(select(Account))).scalars().all() == []


async def test_the_accounts_are_deleted_before_the_bank_session_is_closed(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """If deleting the accounts failed, the request rolls back with the connection still
    active locally: the provider session must not already be gone by then."""
    connection_id = await _connect(app, banking_client, csrf_token)
    seen: list[int] = []
    async with app.state.session_factory() as s:
        household_id = (await s.execute(select(BankConnection))).scalar_one().household_id

        class Spy(FakeBankProvider):
            async def delete_session(self, session_id: str) -> None:
                seen.append(len((await s.execute(select(Account))).scalars().all()))

        await service.remove_connection(
            s,
            Spy(),
            connection_id=uuid.UUID(connection_id),
            actor_id=uuid.uuid4(),
            keys=app.state.data_keys,
            household_id=household_id,
            delete_accounts=True,
            confirm_name="Mock ASPSP",
        )
        await s.rollback()
    assert seen == [0]


async def test_a_refused_callback_on_reconnect_names_the_address_to_allow(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    provider.raise_on["start_authorization"] = ProviderRedirectNotAllowed("refused")
    r = await banking_client.post(
        f"/api/v1/banking/connections/{connection_id}/reconnect",
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 409, r.text
    body = r.json()
    assert body["type"].endswith("/redirect-not-allowed")
    assert body["callback_url"] == "http://testserver/api/v1/banking/callback"


async def test_a_refused_close_is_recorded_and_the_connection_still_revoked(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    provider.raise_on["delete_session"] = ProviderUnavailable("Enable Banking returned 503")
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 204
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
    assert conn.status == "revoked" and conn.last_error == "Enable Banking returned 503"


async def test_a_key_that_cannot_sign_never_blocks_a_disconnect(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """A stored but broken private key fails while signing (ValueError), not as a provider
    error. The disconnect still happens, and the recorded message is fixed: the exception's
    text could echo key material."""
    connection_id = await _connect(app, banking_client, csrf_token)
    provider.raise_on["delete_session"] = ValueError("-----BEGIN PRIVATE KEY----- MIIsecret")
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params={"delete_accounts": "true", "confirm_name": "Mock ASPSP"},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 204, r.text
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        assert (await s.execute(select(Account))).scalars().all() == []
    assert conn.status == "revoked"
    assert conn.last_error and "not closed" in conn.last_error
    assert "PRIVATE KEY" not in conn.last_error and "MIIsecret" not in conn.last_error


async def test_removing_an_already_revoked_connection_never_calls_the_bank(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    """Disconnected already (kept accounts), then "delete its accounts" later: the session
    at the bank was dealt with the first time, so nothing goes over the network now."""
    connection_id = await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        conn.status, conn.last_error = "revoked", "first close failed"
        await s.commit()
    # Neither a ProviderError nor a ValueError: if this is raised, the request fails.
    provider.raise_on["delete_session"] = AssertionError("the bank must not be called")
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params={"delete_accounts": "true", "confirm_name": "Mock ASPSP"},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 204, r.text
    assert provider.deleted == []
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        assert (await s.execute(select(Account))).scalars().all() == []
    assert conn.status == "revoked" and conn.last_error == "first close failed"


async def test_reconnect_refuses_a_connection_from_another_household(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        with pytest.raises(NotFound):
            await service.reconnect(
                s,
                provider,
                connection_id=uuid.UUID(connection_id),
                actor_id=uuid.uuid4(),
                public_url="http://x",
                household_id=uuid.uuid4(),
            )


async def test_remove_connection_refuses_a_connection_from_another_household(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, provider: FakeBankProvider
) -> None:
    connection_id = await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        with pytest.raises(NotFound):
            await service.remove_connection(
                s,
                provider,
                connection_id=uuid.UUID(connection_id),
                actor_id=uuid.uuid4(),
                keys=app.state.data_keys,
                household_id=uuid.uuid4(),
            )


async def test_expired_consents_are_flipped_by_the_sweep(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        conn.valid_until = datetime.now(UTC) - timedelta(minutes=1)
        await s.commit()
        assert await service.expire_due_connections(s) == 1
        await s.commit()
        assert (await s.execute(select(BankConnection))).scalar_one().status == "expired"


async def test_expiring_a_connection_also_stamps_its_accounts_as_consent_expired(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    """Without this, an expired connection's accounts keep `last_sync_status == "ok"` for
    ever - `due_accounts` excludes them (the connection is no longer active), so nothing
    else would ever touch the field, and the UI would read them as healthy indefinitely.
    """
    await _connect(app, banking_client, csrf_token)
    async with app.state.session_factory() as s:
        conn = (await s.execute(select(BankConnection))).scalar_one()
        conn.valid_until = datetime.now(UTC) - timedelta(minutes=1)
        await s.commit()
        assert await service.expire_due_connections(s) == 1
        await s.commit()
        account = (await s.execute(select(Account))).scalar_one()
        assert account.last_sync_status == "consent_expired"
