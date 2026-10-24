"""Removing a connection: what it would delete, and doing it with Enable Banking unconfigured."""

# `household` is declared before anything that opens a session, as elsewhere in this package.
from __future__ import annotations

import uuid
from datetime import date

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.core.errors import NotFound
from finpanel.modules.banking import service
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.models import (
    Account,
    AccountBalance,
    BankConnection,
    BankTransaction,
)
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import NOW, add_tx, committed, csrf


async def _bank(
    app: FastAPI, household: Household, names: tuple[str, ...]
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    """A connection (session id never decryptable: nothing here may need it) and accounts."""
    async with committed(app) as s:
        connection = BankConnection(
            household_id=household.id,
            aspsp_name="Mock ASPSP",
            aspsp_country="PT",
            session_id_encrypted=b"not-a-ciphertext",
            status="active",
            authorized_at=NOW,
            psu_type="personal",
        )
        s.add(connection)
        await s.flush()
        ids = []
        for i, name in enumerate(names):
            account = Account(
                household_id=household.id,
                kind="bank",
                connection_id=connection.id,
                provider_uid=f"uid-{i}",
                identification_hash=f"hash-{i}",
                display_name=name,
                currency="EUR",
            )
            s.add(account)
            await s.flush()
            ids.append(account.id)
        return connection.id, ids


@pytest.mark.parametrize("delete_accounts", [False, True])
async def test_disconnecting_works_with_enable_banking_unconfigured(
    app: FastAPI, household: Household, logged_in: httpx.AsyncClient, delete_accounts: bool
) -> None:
    """Switching to another Enable Banking application, then removing the old connection,
    must work: closing the session at the bank is best effort, never a precondition."""
    connection_id, (account_id,) = await _bank(app, household, ("Current",))
    params: dict[str, str] = {"delete_accounts": str(delete_accounts).lower()}
    if delete_accounts:
        params["confirm_name"] = "Mock ASPSP"
    r = await logged_in.delete(
        f"/api/v1/banking/connections/{connection_id}",
        params=params,
        headers=await csrf(logged_in),
    )
    assert r.status_code == 204, r.text
    async with app.state.session_factory() as s:
        connection = await s.get(BankConnection, connection_id)
        account = await s.get(Account, account_id)
    assert connection is not None and connection.status == "revoked"
    assert connection.last_error and "not closed" in connection.last_error
    assert (account is None) is delete_accounts


async def _with_pairs(app: FastAPI, household: Household) -> dict[str, uuid.UUID]:
    """Current, Savings and an archived Old on one connection, plus a manual Cash account.

    Current <-> Savings is a transfer inside the connection, Current <-> Cash one reaching
    outside it; Old has one entry and Savings one balance.
    """
    connection_id, (current, savings, old) = await _bank(
        app, household, ("Current", "Savings", "Old")
    )
    async with committed(app) as s:
        cash = await service.create_manual_account(
            s,
            household_id=household.id,
            actor_id=household.id,
            display_name="Cash",
            manual_kind="cash",
            currency="EUR",
            amount=0,  # type: ignore[arg-type]
        )
        accounts = {a.id: a for a in (await s.execute(select(Account))).scalars()}
        accounts[old].archived_at = NOW
        a = await add_tx(s, accounts[current], "-100", date(2026, 9, 1))
        b = await add_tx(s, accounts[savings], "100", date(2026, 9, 1))
        await tx.pair_transfer(s, household.id, a.id, b.id, source="manual")
        c = await add_tx(s, accounts[current], "-20", date(2026, 9, 2))
        d = await add_tx(s, cash, "20", date(2026, 9, 2))
        await tx.pair_transfer(s, household.id, c.id, d.id, source="manual")
        await add_tx(s, accounts[old], "-1", date(2026, 9, 3))
        s.add(
            AccountBalance(
                account_id=savings,
                amount=100,
                currency="EUR",
                balance_type="CLBD",
                source="provider",
                captured_at=NOW,
            )
        )
        cash_id = cash.id
    return {
        "connection": connection_id,
        "current": current,
        "savings": savings,
        "old": old,
        "cash": cash_id,
        "outside_half": d.id,
    }


async def test_the_connection_preview_counts_its_accounts_as_one_set(
    app: FastAPI, household: Household, banking_client: httpx.AsyncClient
) -> None:
    """A transfer between two of the connection's own accounts goes entirely: nothing is
    left to sort. Only a pair reaching outside the connection is counted."""
    ids = await _with_pairs(app, household)
    connection_id, current, savings, old = (
        ids["connection"],
        ids["current"],
        ids["savings"],
        ids["old"],
    )

    r = await banking_client.get(f"/api/v1/banking/connections/{connection_id}/deletion")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["connection_id"] == str(connection_id)
    assert body["aspsp_name"] == "Mock ASPSP"
    covered = {x["id"]: x for x in body["accounts"]}
    assert set(covered) == {str(current), str(savings), str(old)}  # archived included
    assert covered[str(old)]["archived_at"] is not None
    assert covered[str(current)]["display_name"] == "Current"
    counts = {i["key"]: i["count"] for i in body["items"]}
    assert set(counts) == {
        "transactions",
        "balances",
        "paired_transfers",
        "plan_role",
        "plan_checklist_lines",
        "closed_month_rows",
        "holdings",
        "investment_entries",
    }
    # Current's two, Savings' one and Old's one; Cash's entry is not the connection's.
    assert counts["transactions"] == 4
    assert counts["balances"] == 1
    # Current <-> Savings stays inside; only Cash's half goes back to be sorted.
    assert counts["paired_transfers"] == 1


async def test_deleting_the_connections_accounts_releases_only_the_outside_half(
    app: FastAPI, household: Household, banking_client: httpx.AsyncClient
) -> None:
    ids = await _with_pairs(app, household)
    r = await banking_client.delete(
        f"/api/v1/banking/connections/{ids['connection']}",
        params={"delete_accounts": "true", "confirm_name": "Mock ASPSP"},
        headers=await csrf(banking_client),
    )
    assert r.status_code == 204, r.text
    async with app.state.session_factory() as s:
        left = {a.id for a in (await s.execute(select(Account))).scalars()}
        rows = (await s.execute(select(BankTransaction))).scalars().all()
    assert left == {ids["cash"]}
    # The inside pair went whole; Cash's half is back to be sorted, with no peer.
    (outside,) = rows
    assert outside.id == ids["outside_half"]
    assert outside.transfer_peer_id is None and outside.classification is None


async def test_another_households_or_unknown_connection_is_a_404(
    banking_client: httpx.AsyncClient,
) -> None:
    # The household is a singleton (`household_singleton_key`), so another household's
    # connection cannot exist over HTTP; `test_the_service_refuses_another_household` covers
    # the scoping itself.
    r = await banking_client.get(f"/api/v1/banking/connections/{uuid.uuid4()}/deletion")
    assert r.status_code == 404


async def test_the_service_refuses_another_household(app: FastAPI, household: Household) -> None:
    connection_id, _ = await _bank(app, household, ("Current",))
    async with app.state.session_factory() as s:
        with pytest.raises(NotFound):
            await service.connection_deletion(s, connection_id, uuid.uuid4())
