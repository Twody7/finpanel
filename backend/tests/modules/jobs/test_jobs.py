import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from finpanel.core.registry import JobDescriptor, job_registry
from finpanel.modules.household.models import Household
from finpanel.modules.jobs import service as jobs_service
from finpanel.modules.jobs.models import JobRun
from finpanel.modules.settings.service import SettingsService


async def test_jobs_api_lists_and_enqueues(logged_in: httpx.AsyncClient) -> None:
    names = {j["name"] for j in (await logged_in.get("/api/v1/jobs")).json()}
    assert {
        "maintenance.prune_sessions",
        "maintenance.prune_audit_log",
        "maintenance.prune_job_runs",
    } <= names
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post(
        "/api/v1/jobs/maintenance.prune_sessions/run", headers={"X-CSRF-Token": csrf}
    )
    assert r.status_code == 202 and r.json()["status"] == "queued"
    runs = (await logged_in.get("/api/v1/jobs/maintenance.prune_sessions/runs")).json()
    assert runs[0]["status"] == "queued"
    r404 = await logged_in.post("/api/v1/jobs/nope/run", headers={"X-CSRF-Token": csrf})
    assert r404.status_code == 404


async def test_run_now_records_an_empty_payload(logged_in: httpx.AsyncClient) -> None:
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post(
        "/api/v1/jobs/maintenance.prune_sessions/run", headers={"X-CSRF-Token": csrf}
    )
    assert r.status_code == 202 and r.json()["payload"] == {}


async def test_run_now_answers_the_run_already_waiting_or_running(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    # F6: each click used to queue another full run (a backup is a pg_dump and an upload).
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    url = "/api/v1/jobs/maintenance.prune_sessions/run"
    first = await logged_in.post(url, headers={"X-CSRF-Token": csrf})
    second = await logged_in.post(url, headers={"X-CSRF-Token": csrf})
    assert second.status_code == 202 and second.json()["id"] == first.json()["id"]
    async with app.state.session_factory() as s:
        run = await s.get(JobRun, uuid.UUID(first.json()["id"]))
        assert run is not None
        run.status = "running"
        await s.commit()
    third = await logged_in.post(url, headers={"X-CSRF-Token": csrf})
    assert third.json()["id"] == first.json()["id"]
    async with app.state.session_factory() as s:
        run = await s.get(JobRun, uuid.UUID(first.json()["id"]))
        assert run is not None
        run.status = "success"
        await s.commit()
    fourth = await logged_in.post(url, headers={"X-CSRF-Token": csrf})
    assert fourth.json()["id"] != first.json()["id"]


async def test_run_now_is_not_answered_by_a_targeted_run(
    logged_in: httpx.AsyncClient, app: FastAPI
) -> None:
    # A run for one account (`{"account_id": ...}`) is not the whole job Run now asks for.
    async with app.state.session_factory() as s:
        targeted = await jobs_service.enqueue(
            s, "maintenance.prune_sessions", {"account_id": str(uuid.uuid4())}
        )
        await s.commit()
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post(
        "/api/v1/jobs/maintenance.prune_sessions/run", headers={"X-CSRF-Token": csrf}
    )
    assert r.json()["id"] != str(targeted.id) and r.json()["payload"] == {}


async def test_get_run_by_id_returns_it_with_payload_and_metadata(
    logged_in: httpx.AsyncClient,
) -> None:
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    enqueued = await logged_in.post(
        "/api/v1/jobs/maintenance.prune_sessions/run", headers={"X-CSRF-Token": csrf}
    )
    run_id = enqueued.json()["id"]
    r = await logged_in.get(f"/api/v1/jobs/runs/{run_id}")
    assert r.status_code == 200
    body = r.json()
    assert body["id"] == run_id
    assert body["job_name"] == "maintenance.prune_sessions"
    assert body["status"] == "queued"
    assert body["payload"] == {}
    assert body["metadata"] == {}


async def test_get_run_by_unknown_id_is_404(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get(f"/api/v1/jobs/runs/{uuid.uuid4()}")
    assert r.status_code == 404


async def test_get_run_requires_a_session(client: httpx.AsyncClient) -> None:
    r = await client.get(f"/api/v1/jobs/runs/{uuid.uuid4()}")
    assert r.status_code == 401


async def test_a_queued_run_is_the_jobs_active_run_not_its_last(
    logged_in: httpx.AsyncClient,
) -> None:
    def job(jobs: list[dict[str, object]]) -> dict[str, object]:
        return next(j for j in jobs if j["name"] == "maintenance.prune_sessions")

    before = job((await logged_in.get("/api/v1/jobs")).json())
    assert before["active_run"] is None
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    queued = await logged_in.post(
        "/api/v1/jobs/maintenance.prune_sessions/run", headers={"X-CSRF-Token": csrf}
    )
    after = job((await logged_in.get("/api/v1/jobs")).json())
    active = after["active_run"]
    assert isinstance(active, dict)
    assert active["id"] == queued.json()["id"] and active["status"] == "queued"
    # "Last run" stays the last one that finished.
    assert after["last_run"] == before["last_run"]


async def _noop(_ctx: Any, _payload: dict[str, Any]) -> dict[str, Any]:
    return {}


async def test_a_settings_driven_job_lists_its_live_schedule(
    logged_in: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    current: dict[str, Any] = {"trigger": {"trigger": "cron", "hour": 4, "minute": 30}}

    async def schedule(_: SettingsService) -> dict[str, Any] | None:
        return current["trigger"]

    monkeypatch.setitem(
        job_registry._items, "t.live", JobDescriptor("t.live", _noop, schedule=schedule)
    )

    async def trigger() -> Any:
        jobs = (await logged_in.get("/api/v1/jobs")).json()
        return next(j["trigger"] for j in jobs if j["name"] == "t.live")

    assert await trigger() == {"trigger": "cron", "hour": 4, "minute": 30}
    current["trigger"] = None
    assert await trigger() == {"trigger": "off"}


async def test_latest_last_success_and_first_run(household: Household, app: FastAPI) -> None:
    now = datetime.now(UTC)
    async with app.state.session_factory() as s:
        for status, ago in (("success", 3), ("failed", 2), ("queued", 1)):
            s.add(
                JobRun(
                    job_name="t.reads",
                    status=status,
                    created_at=now - timedelta(days=ago),
                    finished_at=None if status == "queued" else now - timedelta(days=ago),
                    metadata_={},
                )
            )
        await s.commit()
        latest = await jobs_service.latest_run(s, "t.reads")
        success = await jobs_service.last_success(s, "t.reads")
        first = await jobs_service.first_run_at(s, "t.reads")
    assert latest is not None and latest.status == "queued"
    assert success is not None and success.status == "success"
    assert first is not None and abs(first - (now - timedelta(days=3))) < timedelta(seconds=1)
    async with app.state.session_factory() as s:
        assert await jobs_service.latest_run(s, "t.none") is None
        assert await jobs_service.last_success(s, "t.none") is None
        assert await jobs_service.first_run_at(s, "t.none") is None
