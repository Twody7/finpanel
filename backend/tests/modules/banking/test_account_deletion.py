# `household` must be declared BEFORE `db` in every test signature here: fixtures tear down
# in reverse order and the household fixture's TRUNCATE needs the lock the db fixture's open
# transaction holds.
from __future__ import annotations

import uuid
from datetime import date

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog
from finpanel.core.errors import NotFound
from finpanel.core.registry import AccountArchivingRegistry, AccountDeletingRegistry
from finpanel.modules.banking import service
from finpanel.modules.banking import transaction_service as tx
from finpanel.modules.banking.errors import ConfirmNameMismatch
from finpanel.modules.banking.models import Account, AccountBalance, BankTransaction
from finpanel.modules.household.models import Household
from tests.modules.expenses.conftest import add_tx, bank_account

BANKING_KEYS = {"transactions", "balances", "paired_transfers"}
ALL_KEYS = BANKING_KEYS | {
    "plan_role",
    "plan_checklist_lines",
    "closed_month_rows",
    "holdings",
    "investment_entries",
}


async def _create_manual(client: httpx.AsyncClient, csrf: str) -> dict:
    r = await client.post(
        "/api/v1/accounts",
        headers={"X-CSRF-Token": csrf},
        json={
            "display_name": "Broker cash",
            "manual_kind": "broker_cash",
            "currency": "EUR",
            "amount": "250.00",
        },
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


def _counts(items: list[tuple[str, int]]) -> dict[str, int]:
    return dict(items)


async def test_the_deletion_preview_lists_what_goes_with_a_manual_account(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.get(f"/api/v1/accounts/{account['id']}/deletion")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["account_id"] == account["id"] and body["display_name"] == "Broker cash"
    counts = {i["key"]: i["count"] for i in body["items"]}
    # Every key is there, zero or not: the page decides what to hide.
    assert set(counts) == ALL_KEYS
    assert counts["balances"] == 1  # the opening balance
    assert counts["transactions"] == 0 and counts["paired_transfers"] == 0
    assert counts["plan_role"] == 0


async def test_deleting_a_manual_account_removes_it_and_its_balances(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.delete(
        f"/api/v1/accounts/{account['id']}",
        params={"confirm_name": "  broker CASH "},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 204, r.text
    listed = (
        await banking_client.get("/api/v1/accounts", params={"include_archived": True})
    ).json()
    assert listed == []
    async with app.state.session_factory() as s:
        assert (await s.execute(select(func.count()).select_from(AccountBalance))).scalar() == 0
        entry = (
            await s.execute(select(AuditLog).where(AuditLog.action == "account.deleted"))
        ).scalar_one()
    assert entry.target_id == account["id"]
    # Ids and counts only: never the account's name.
    assert entry.metadata_["kind"] == "manual"
    # Module counts sit under one key, so none can overwrite a fixed one.
    assert entry.metadata_["impact"]["balances"] == 1
    assert entry.metadata_["impact"]["transactions"] == 0
    assert "Broker cash" not in str(entry.metadata_)
    r = await banking_client.get(f"/api/v1/accounts/{account['id']}/deletion")
    assert r.status_code == 404


async def test_archiving_moved_to_its_own_route_and_an_archived_account_can_be_deleted(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    h = {"X-CSRF-Token": csrf_token}
    r = await banking_client.post(f"/api/v1/accounts/{account['id']}/archive", headers=h)
    assert r.status_code == 204
    archived = (
        await banking_client.get("/api/v1/accounts", params={"include_archived": True})
    ).json()
    assert archived[0]["archived_at"] is not None
    r = await banking_client.delete(
        f"/api/v1/accounts/{account['id']}", params={"confirm_name": "Broker cash"}, headers=h
    )
    assert r.status_code == 204
    listed = (
        await banking_client.get("/api/v1/accounts", params={"include_archived": True})
    ).json()
    assert listed == []


async def test_deleting_a_bank_account_releases_the_far_side_of_its_transfers(
    household: Household, db: AsyncSession
) -> None:
    current = await bank_account(household, db, name="Current")
    savings = await bank_account(household, db, name="Savings", uid="uid-2")
    out = await add_tx(db, current, "-300", date(2026, 9, 5), counterparty=None)
    inn = await add_tx(db, savings, "300", date(2026, 9, 5), counterparty=None)
    await add_tx(db, current, "-12.50", date(2026, 9, 6))
    kept = await add_tx(db, savings, "-1", date(2026, 9, 7))
    await tx.pair_transfer(db, household.id, out.id, inn.id, source="manual")
    await service.record_balance(
        db,
        current,
        amount=out.amount,
        currency="EUR",
        balance_type="CLBD",
        reference_date=None,
        source="provider",
    )

    preview = await service.account_deletion(db, current.id, household.id)
    counts = _counts(preview.items)
    assert BANKING_KEYS <= set(counts)
    assert counts["transactions"] == 2 and counts["balances"] == 1
    assert counts["paired_transfers"] == 1

    await service.delete_account(db, household.id, current.id, household.id, confirm_name="Current")
    assert await db.get(Account, current.id) is None
    left = {
        r.id: r
        for r in (
            await db.execute(select(BankTransaction).execution_options(populate_existing=True))
        ).scalars()
    }
    assert set(left) == {inn.id, kept.id}
    # The other side is unsorted again, not "a transfer with no peer".
    assert left[inn.id].transfer_peer_id is None
    assert left[inn.id].classification is None and left[inn.id].triage_source is None
    assert await db.get(Account, savings.id) is not None


async def test_a_transfer_inside_the_deleted_account_goes_without_trouble(
    household: Household, db: AsyncSession
) -> None:
    current = await bank_account(household, db)
    a = await add_tx(db, current, "-5", date(2026, 9, 5))
    b = await add_tx(db, current, "5", date(2026, 9, 5))
    await tx.pair_transfer(db, household.id, a.id, b.id, source="manual")
    counts = _counts((await service.account_deletion(db, current.id, household.id)).items)
    # Both halves go with the account: nobody else is left unpaired.
    assert counts["paired_transfers"] == 0
    await service.delete_account(db, household.id, current.id, household.id, confirm_name="Current")
    assert (await db.execute(select(func.count()).select_from(BankTransaction))).scalar() == 0


async def test_deletion_refuses_an_account_from_another_household(
    household: Household, db: AsyncSession
) -> None:
    # Service level: the household is a singleton, so a second one cannot exist over HTTP.
    account = await bank_account(household, db)
    await add_tx(db, account, "-1", date(2026, 9, 1))
    with pytest.raises(NotFound):
        await service.account_deletion(db, account.id, uuid.uuid4())
    with pytest.raises(NotFound):
        await service.delete_account(
            db, uuid.uuid4(), account.id, uuid.uuid4(), confirm_name="Current"
        )
    assert await db.get(Account, account.id) is not None
    assert (await db.execute(select(func.count()).select_from(BankTransaction))).scalar() == 1


async def test_an_unknown_account_is_a_404_on_both_routes(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    missing = uuid.uuid4()
    assert (await banking_client.get(f"/api/v1/accounts/{missing}/deletion")).status_code == 404
    r = await banking_client.delete(
        f"/api/v1/accounts/{missing}",
        params={"confirm_name": "x"},
        headers={"X-CSRF-Token": csrf_token},
    )
    assert r.status_code == 404


@pytest.mark.parametrize("params", [{}, {"confirm_name": ""}, {"confirm_name": "Broker"}])
async def test_a_delete_without_the_right_name_is_refused_and_deletes_nothing(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str, params: dict[str, str]
) -> None:
    """An SPA bundle from before this change still sends a bare DELETE to archive.

    It must get a 422, not silently delete the account it meant to hide.
    """
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.delete(
        f"/api/v1/accounts/{account['id']}", params=params, headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 422, r.text
    async with app.state.session_factory() as s:
        found = await s.get(Account, uuid.UUID(account["id"]))
    assert found is not None and found.archived_at is None


async def test_the_service_checks_the_name_too(household: Household, db: AsyncSession) -> None:
    account = await bank_account(household, db, name="Current")
    with pytest.raises(ConfirmNameMismatch):
        await service.delete_account(
            db, household.id, account.id, household.id, confirm_name="Savings"
        )
    assert await db.get(Account, account.id) is not None


async def test_modules_act_before_the_rows_go_and_a_failing_one_stops_the_deletion(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    account = await bank_account(household, db, name="Current")
    await add_tx(db, account, "-5", date(2026, 9, 1))
    seen: list[int] = []

    async def counts_first(s: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID) -> None:
        # Still there: the hook runs before the cascade.
        seen.append(
            (
                await s.execute(
                    select(func.count()).where(BankTransaction.account_id == account_id)
                )
            ).scalar_one()
        )

    async def refuses(s: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID) -> None:
        raise RuntimeError("a module could not get ready")

    hooks = AccountDeletingRegistry()
    hooks.register("first", counts_first)
    monkeypatch.setattr(service, "account_deleting", hooks)
    other = await bank_account(household, db, name="Savings", uid="u2")
    await service.delete_account(db, household.id, other.id, household.id, confirm_name="Savings")
    assert seen == [0]
    hooks.register("second", refuses)
    with pytest.raises(RuntimeError):
        await service.delete_account(
            db, household.id, account.id, household.id, confirm_name="Current"
        )
    assert seen == [0, 1]
    assert await db.get(Account, account.id) is not None


@pytest.mark.parametrize("name", ["", "   ", "\t"])
async def test_an_account_name_cannot_be_blank(
    banking_client: httpx.AsyncClient, csrf_token: str, name: str
) -> None:
    """Every account must be confirmable by typing its name, so none may be blank."""
    h = {"X-CSRF-Token": csrf_token}
    r = await banking_client.post(
        "/api/v1/accounts",
        headers=h,
        json={"display_name": name, "manual_kind": "cash", "currency": "EUR", "amount": "0"},
    )
    assert r.status_code == 422, r.text
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.patch(
        f"/api/v1/accounts/{account['id']}", headers=h, json={"display_name": name}
    )
    assert r.status_code == 422, r.text


async def test_account_names_are_stored_trimmed(
    banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    account = await _create_manual(banking_client, csrf_token)
    r = await banking_client.patch(
        f"/api/v1/accounts/{account['id']}",
        headers={"X-CSRF-Token": csrf_token},
        json={"display_name": "  Spare cash  "},
    )
    assert r.status_code == 200 and r.json()["display_name"] == "Spare cash"


async def test_a_large_account_is_deleted_in_set_statements(
    household: Household, db: AsyncSession
) -> None:
    """More rows than asyncpg's 32,767 bind parameters: nothing may list them one by one."""
    big = await bank_account(household, db, name="Big")
    other = await bank_account(household, db, name="Other", uid="uid-2")
    await db.execute(
        text(
            "insert into bank_transaction (id, household_id, account_id, dedupe_key, amount,"
            " currency, status, effective_date, raw, last_seen_at)"
            " select gen_random_uuid(), :h, :a, 'bulk:' || g, -1, 'EUR', 'booked',"
            " date '2026-09-01', '{}'::jsonb, now() from generate_series(1, 33000) g"
        ),
        {"h": household.id, "a": big.id},
    )
    out = await add_tx(db, big, "-300", date(2026, 9, 5), counterparty=None)
    inn = await add_tx(db, other, "300", date(2026, 9, 5), counterparty=None)
    await tx.pair_transfer(db, household.id, out.id, inn.id, source="manual")
    counts = _counts((await service.account_deletion(db, big.id, household.id)).items)
    assert counts["transactions"] == 33001 and counts["paired_transfers"] == 1
    await service.delete_account(db, household.id, big.id, household.id, confirm_name="Big")
    left = (
        (await db.execute(select(BankTransaction).execution_options(populate_existing=True)))
        .scalars()
        .all()
    )
    assert [r.id for r in left] == [inn.id]
    assert left[0].transfer_peer_id is None and left[0].classification is None


async def test_modules_act_as_an_account_is_archived_and_a_failing_one_stops_the_archive(
    household: Household, db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`account_archiving`: each hook runs in the archive's own transaction, before the account
    is stamped archived, and one that raises leaves the account as it was."""
    account = await bank_account(household, db, name="Current")
    actor = uuid.uuid4()
    seen: list[tuple[uuid.UUID, uuid.UUID, uuid.UUID, bool]] = []

    async def sees(
        s: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID, actor_id: uuid.UUID
    ) -> None:
        # The archive's session, so whatever the hook writes commits or rolls back with it.
        assert s is db
        row = await s.get(Account, account_id)
        assert row is not None
        seen.append((household_id, account_id, actor_id, row.archived_at is None))

    async def refuses(
        s: AsyncSession, household_id: uuid.UUID, account_id: uuid.UUID, actor_id: uuid.UUID
    ) -> None:
        raise RuntimeError("a module could not let the account go")

    hooks = AccountArchivingRegistry()
    hooks.register("first", sees)
    monkeypatch.setattr(service, "account_archiving", hooks)
    await service.archive_account(db, actor, account.id, household.id)
    assert seen == [(household.id, account.id, actor, True)]
    assert account.archived_at is not None

    other = await bank_account(household, db, name="Savings", uid="u2")
    hooks.register("second", refuses)
    with pytest.raises(RuntimeError):
        await service.archive_account(db, actor, other.id, household.id)
    await db.refresh(other)
    assert other.archived_at is None
    archived = (
        await db.execute(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.action == "account.archived", AuditLog.target_id == str(other.id))
        )
    ).scalar_one()
    assert archived == 0
