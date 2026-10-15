from __future__ import annotations

import uuid
from datetime import UTC, datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select

from finpanel.modules.banking import jobs, service, sync
from finpanel.modules.banking.models import Account, BankConnection, BankTransaction
from finpanel.modules.household.models import Household
from finpanel.modules.jobs.models import JobRun
from finpanel.worker.runner import JobContext
from tests.modules.banking.conftest import FakeBankProvider


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


async def _due_bank_account(app: FastAPI, household: Household, name: str) -> Account:
    """A bank account behind a live connection, never synced, so a sweep would touch it."""
    async with app.state.session_factory() as s:
        connection = BankConnection(
            household_id=household.id,
            aspsp_name="Mock ASPSP",
            aspsp_country="PT",
            session_id_encrypted=b"x",
            status="active",
            authorized_at=datetime.now(UTC),
            psu_type="personal",
        )
        s.add(connection)
        await s.flush()
        account = Account(
            household_id=household.id,
            kind="bank",
            connection_id=connection.id,
            provider_uid=f"uid-{name}",
            identification_hash=f"hash-{name}",
            display_name=name,
            currency="EUR",
        )
        s.add(account)
        await s.commit()
        await s.refresh(account)
        return account


async def test_the_job_is_registered_and_listed(banking_client: httpx.AsyncClient) -> None:
    names = {j["name"] for j in (await banking_client.get("/api/v1/jobs")).json()}
    assert jobs.JOB_NAME in names


async def test_an_unconfigured_instance_reports_instead_of_crashing(app: FastAPI) -> None:
    # No Enable Banking application id or key is stored in this test's settings.
    result = await jobs.sync_accounts(_ctx(app), {})
    assert result["status"] == "not_configured"
    assert result["synced"] == 0


async def test_sync_now_enqueues_a_run_naming_just_that_account(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    created = await banking_client.post(
        "/api/v1/accounts",
        headers={"X-CSRF-Token": csrf_token},
        json={
            "display_name": "Broker cash",
            "manual_kind": "broker_cash",
            "currency": "USD",
            "amount": "1.00",
        },
    )
    account_id = created.json()["id"]
    r = await banking_client.post(
        f"/api/v1/accounts/{account_id}/sync", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 202
    body = r.json()
    assert body["job_name"] == jobs.JOB_NAME and body["status"] == "queued"
    # The payload is what makes this a targeted run rather than a full sweep.
    assert body["payload"] == {"account_id": account_id}
    async with app.state.session_factory() as s:
        run = (await s.execute(select(JobRun))).scalar_one()
    assert run.payload == {"account_id": account_id}


async def test_a_targeted_run_for_an_unknown_account_does_nothing(app: FastAPI) -> None:
    # A targeted run whose account does not exist must do nothing and say so, rather than
    # quietly falling back to sweeping every account in the household. The target is now
    # resolved before any provider is built, so this exercises the guard itself rather than
    # short-circuiting on "not configured" the way it used to.
    result = await jobs.sync_accounts(
        _ctx(app), {"account_id": "00000000-0000-0000-0000-000000000000"}
    )
    assert result["status"] == "ok"
    assert result["synced"] == 0


async def test_a_malformed_account_id_is_not_a_crash(app: FastAPI) -> None:
    result = await jobs.sync_accounts(_ctx(app), {"account_id": "not-a-uuid"})
    assert result["status"] == "ok"
    assert result["synced"] == 0


async def test_an_unknown_target_never_sweeps_other_due_accounts(
    app: FastAPI,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
    provider: FakeBankProvider,
) -> None:
    """The test that actually discriminates "did nothing" from "swept everything".

    Two genuinely due bank accounts exist, and the provider is configured (so a sweep would
    not be masked by "not configured"). A run targeted at an id that does not exist must
    still touch neither of them.
    """
    one = await _due_bank_account(app, household, "one")
    two = await _due_bank_account(app, household, "two")

    # `jobs.py` imports its own reference to `build_provider`; `banking_client`'s monkeypatch
    # of `finpanel.modules.banking.router.build_provider` does not reach it.
    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.jobs.build_provider", _fake_build_provider)

    result = await jobs.sync_accounts(_ctx(app), {"account_id": str(uuid.uuid4())})
    assert result["synced"] == 0

    async with app.state.session_factory() as s:
        refreshed_one = await s.get(Account, one.id)
        refreshed_two = await s.get(Account, two.id)
        assert refreshed_one is not None and refreshed_one.last_synced_at is None
        assert refreshed_two is not None and refreshed_two.last_synced_at is None
        tx_count = (await s.execute(select(func.count()).select_from(BankTransaction))).scalar_one()
        assert tx_count == 0


async def test_sync_now_for_an_unknown_account_is_a_404_and_queues_nothing(
    banking_client: httpx.AsyncClient, csrf_token: str, app: FastAPI
) -> None:
    r = await banking_client.post(
        f"/api/v1/accounts/{uuid.uuid4()}/sync", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 404
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(JobRun))).scalar_one()
    assert count == 0


async def test_a_targeted_runs_metadata_names_the_account_even_on_the_early_return(
    app: FastAPI,
) -> None:
    """The early return for an unknown/non-syncable target is still a targeted run."""
    target = str(uuid.uuid4())
    result = await jobs.sync_accounts(_ctx(app), {"account_id": target})
    assert result["account_id"] == target


async def test_a_successful_targeted_runs_metadata_names_the_account(
    app: FastAPI,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
    provider: FakeBankProvider,
) -> None:
    account = await _due_bank_account(app, household, "one")

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.jobs.build_provider", _fake_build_provider)

    result = await jobs.sync_accounts(_ctx(app), {"account_id": str(account.id)})
    assert result["status"] == "ok"
    assert result["synced"] == 1
    assert result["account_id"] == str(account.id)


async def test_a_sweeps_metadata_never_names_an_account(app: FastAPI) -> None:
    # Unconfigured in this test's settings, so this exercises the not_configured path -
    # still a sweep (no account_id in the payload), so no account_id belongs in the result.
    result = await jobs.sync_accounts(_ctx(app), {})
    assert "account_id" not in result


async def test_a_successful_sweeps_metadata_never_names_an_account(
    app: FastAPI,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
    provider: FakeBankProvider,
) -> None:
    await _due_bank_account(app, household, "one")

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.jobs.build_provider", _fake_build_provider)

    result = await jobs.sync_accounts(_ctx(app), {})
    assert result["status"] == "ok"
    assert result["synced"] == 1
    assert "account_id" not in result


async def _disconnect(app: FastAPI, account: Account) -> None:
    async with app.state.session_factory() as s:
        connection = await s.get(BankConnection, account.connection_id)
        assert connection is not None
        connection.status = "revoked"
        await s.commit()


async def test_sync_now_for_a_disconnected_account_is_a_409_and_queues_nothing(
    app: FastAPI,
    household: Household,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
) -> None:
    """Disconnecting must stop every pull of bank data, the one-off ones too: the provider
    session may still be alive if closing it failed."""
    account = await _due_bank_account(app, household, "gone")
    await _disconnect(app, account)
    r = await banking_client.post(
        f"/api/v1/accounts/{account.id}/sync", headers={"X-CSRF-Token": csrf_token}
    )
    assert r.status_code == 409, r.text
    assert "disconnected" in r.json()["detail"]
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(JobRun))).scalar_one()
    assert count == 0


async def test_a_targeted_run_for_a_disconnected_account_does_nothing(
    app: FastAPI,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
    provider: FakeBankProvider,
) -> None:
    """A run queued before the disconnect (or a tampered payload) must not reach the bank."""
    account = await _due_bank_account(app, household, "gone")
    await _disconnect(app, account)

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.jobs.build_provider", _fake_build_provider)
    result = await jobs.sync_accounts(_ctx(app), {"account_id": str(account.id)})
    assert result["status"] == "ok" and result["synced"] == 0
    assert result["account_id"] == str(account.id)
    assert provider.transaction_calls == []
    async with app.state.session_factory() as s:
        refreshed = await s.get(Account, account.id)
    assert refreshed is not None and refreshed.last_synced_at is None


async def test_an_account_deleted_mid_sweep_is_skipped_and_the_others_still_sync(
    app: FastAPI,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
    provider: FakeBankProvider,
) -> None:
    """The sweep loads its accounts up front; one deleted before its turn must not abort it."""
    gone = await _due_bank_account(app, household, "gone")
    kept = await _due_bank_account(app, household, "kept")

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.jobs.build_provider", _fake_build_provider)
    loaded = sync.due_accounts

    async def _due_then_delete(session: object, **kw: object) -> list[Account]:
        accounts = await loaded(session, **kw)  # type: ignore[arg-type]
        async with app.state.session_factory() as other:
            await service.delete_account(
                other, household.id, gone.id, household.id, confirm_name="gone"
            )
            await other.commit()
        return accounts

    monkeypatch.setattr("finpanel.modules.banking.sync.due_accounts", _due_then_delete)
    result = await jobs.sync_accounts(_ctx(app), {})
    assert result["status"] == "ok"
    assert result["synced"] == 1 and result["failures"] == []
    async with app.state.session_factory() as s:
        refreshed = await s.get(Account, kept.id)
        assert await s.get(Account, gone.id) is None
    assert refreshed is not None and refreshed.last_sync_status == "ok"


async def test_recording_a_failure_on_a_vanished_account_is_not_an_error(
    app: FastAPI, household: Household
) -> None:
    gone = await _due_bank_account(app, household, "gone")
    async with app.state.session_factory() as s:
        account = await s.get(Account, gone.id)
        assert account is not None
        async with app.state.session_factory() as other:
            await service.delete_account(
                other, household.id, gone.id, household.id, confirm_name="gone"
            )
            await other.commit()
        result = sync.SyncResult(account_id=str(gone.id), status="ok")
        out = await sync._record_failure(s, account, result, "error", RuntimeError("boom"))
    assert out.status == "error"


async def test_an_account_deleted_during_its_own_successful_sync_never_aborts_the_sweep(
    app: FastAPI,
    household: Household,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The delete takes no lock the sync holds, so it lands mid-run; a run that then writes
    nothing reaches its success path and flushes onto a row that is gone."""
    gone = await _due_bank_account(app, household, "gone")
    kept = await _due_bank_account(app, household, "kept")

    class DeletesFirstAccount(FakeBankProvider):
        async def fetch_balances(self, account_uid: str) -> list:  # type: ignore[type-arg]
            if account_uid == "uid-gone":
                async with app.state.session_factory() as other:
                    await service.delete_account(
                        other, household.id, gone.id, household.id, confirm_name="gone"
                    )
                    await other.commit()
            return []

    provider = DeletesFirstAccount()

    async def _fake_build_provider(*_args: object, **_kwargs: object) -> FakeBankProvider:
        return provider

    monkeypatch.setattr("finpanel.modules.banking.jobs.build_provider", _fake_build_provider)
    result = await jobs.sync_accounts(_ctx(app), {})
    assert result["status"] == "ok"
    assert result["synced"] == 1 and result["failures"] == []
    async with app.state.session_factory() as s:
        assert await s.get(Account, gone.id) is None
        refreshed = await s.get(Account, kept.id)
    assert refreshed is not None and refreshed.last_sync_status == "ok"


async def _set(app: FastAPI, account: Account, **fields: object) -> None:
    """Change an account (or, with `connection_status`, its connection) behind the API's back."""
    async with app.state.session_factory() as s:
        row = await s.get(Account, account.id)
        assert row is not None
        status = fields.pop("connection_status", None)
        for key, value in fields.items():
            setattr(row, key, value)
        if status is not None:
            connection = await s.get(BankConnection, row.connection_id)
            assert connection is not None
            connection.status = status
        await s.commit()


async def test_sync_all_queues_one_run_per_bank_account_that_can_sync(
    app: FastAPI,
    household: Household,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
) -> None:
    """Every connected, active bank account gets its own targeted run; the ones that cannot
    sync now are named with the reason, and manual, archived or disconnected ones are left out."""
    one = await _due_bank_account(app, household, "one")
    two = await _due_bank_account(app, household, "two")
    limited = await _due_bank_account(app, household, "limited")
    await _set(app, limited, last_sync_status="rate_limited")
    expired = await _due_bank_account(app, household, "expired")
    await _set(app, expired, connection_status="expired")
    gone = await _due_bank_account(app, household, "gone")
    await _set(app, gone, connection_status="revoked")
    archived = await _due_bank_account(app, household, "archived")
    await _set(app, archived, archived_at=datetime.now(UTC))
    await banking_client.post(
        "/api/v1/accounts",
        headers={"X-CSRF-Token": csrf_token},
        json={
            "display_name": "Cash",
            "manual_kind": "cash",
            "currency": "EUR",
            "amount": "1.00",
        },
    )

    r = await banking_client.post("/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token})

    assert r.status_code == 202, r.text
    body = r.json()
    runs = {x["account_id"]: x["run"] for x in body["runs"]}
    assert set(runs) == {str(one.id), str(two.id)}
    for account_id, run in runs.items():
        assert run["job_name"] == jobs.JOB_NAME and run["status"] == "queued"
        assert run["payload"] == {"account_id": account_id}
    assert sorted((x["account_id"], x["reason"]) for x in body["skipped"]) == sorted(
        [(str(limited.id), "rate_limited"), (str(expired.id), "reconnect")]
    )
    async with app.state.session_factory() as s:
        queued = list((await s.execute(select(JobRun))).scalars())
    assert sorted(run.payload["account_id"] for run in queued) == sorted(runs)


async def test_sync_all_hands_back_a_run_already_waiting_instead_of_queueing_another(
    app: FastAPI,
    household: Household,
    banking_client: httpx.AsyncClient,
    csrf_token: str,
) -> None:
    """A second click (another tab, a reload) follows the sync already on its way rather than
    asking the bank twice."""
    account = await _due_bank_account(app, household, "one")
    first = await banking_client.post("/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token})
    second = await banking_client.post(
        "/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token}
    )
    assert second.status_code == 202
    assert second.json()["runs"] == first.json()["runs"]
    assert first.json()["runs"][0]["account_id"] == str(account.id)
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(JobRun))).scalar_one()
    assert count == 1


async def test_sync_all_with_nothing_to_sync_queues_nothing(
    app: FastAPI, banking_client: httpx.AsyncClient, csrf_token: str
) -> None:
    r = await banking_client.post("/api/v1/accounts/sync", headers={"X-CSRF-Token": csrf_token})
    assert r.status_code == 202
    assert r.json() == {"runs": [], "skipped": []}
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(JobRun))).scalar_one()
    assert count == 0


async def test_sync_all_needs_the_csrf_token(
    app: FastAPI, household: Household, banking_client: httpx.AsyncClient
) -> None:
    await _due_bank_account(app, household, "one")
    r = await banking_client.post("/api/v1/accounts/sync")
    assert r.status_code == 403
    async with app.state.session_factory() as s:
        count = (await s.execute(select(func.count()).select_from(JobRun))).scalar_one()
    assert count == 0


async def test_sync_all_needs_a_session(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/accounts/sync")
    assert r.status_code == 401
