import uuid

import httpx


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
