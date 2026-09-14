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
