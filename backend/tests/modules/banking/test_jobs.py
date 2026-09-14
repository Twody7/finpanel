from __future__ import annotations

import httpx
from fastapi import FastAPI
from sqlalchemy import select

from finpanel.modules.banking import jobs
from finpanel.modules.jobs.models import JobRun
from finpanel.worker.runner import JobContext


def _ctx(app: FastAPI) -> JobContext:
    return JobContext(app.state.session_factory, app.state.settings, app.state.data_keys)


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
    # quietly falling back to sweeping every account in the household.
    result = await jobs.sync_accounts(
        _ctx(app), {"account_id": "00000000-0000-0000-0000-000000000000"}
    )
    assert result["synced"] == 0


async def test_a_malformed_account_id_is_not_a_crash(app: FastAPI) -> None:
    result = await jobs.sync_accounts(_ctx(app), {"account_id": "not-a-uuid"})
    assert result["synced"] == 0
