import httpx


async def test_update_household_and_complete_setup(logged_in: httpx.AsyncClient) -> None:
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.patch(
        "/api/v1/household",
        json={"name": "Maple Street", "locale": "pt-PT"},
        headers={"X-CSRF-Token": csrf},
    )
    assert (
        r.status_code == 200
        and r.json()["name"] == "Maple Street"
        and r.json()["base_currency"] == "EUR"
    )
    bad = await logged_in.patch(
        "/api/v1/household", json={"base_currency": "EURO"}, headers={"X-CSRF-Token": csrf}
    )
    assert bad.status_code == 422
    r = await logged_in.post("/api/v1/setup/complete", headers={"X-CSRF-Token": csrf})
    assert r.status_code == 200 and r.json()["setup_completed"] is True
    assert (await logged_in.get("/api/v1/auth/session")).json()["user"]["setup_completed"] is True


async def test_setup_progress_is_persisted_and_validated(logged_in: httpx.AsyncClient) -> None:
    csrf = {"X-CSRF-Token": (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]}
    assert (await logged_in.get("/api/v1/household")).json()["setup_progress"] == {}

    r = await logged_in.put(
        "/api/v1/setup/progress",
        json={"steps": {"household": "done", "integrations": "skipped"}},
        headers=csrf,
    )
    assert r.status_code == 200
    assert r.json()["setup_progress"] == {"household": "done", "integrations": "skipped"}
    assert (await logged_in.get("/api/v1/household")).json()["setup_progress"] == {
        "household": "done",
        "integrations": "skipped",
    }
    # The map is replaced, not merged, so the wizard can undo a "skipped" by leaving it out.
    r = await logged_in.put(
        "/api/v1/setup/progress", json={"steps": {"household": "done"}}, headers=csrf
    )
    assert r.json()["setup_progress"] == {"household": "done"}

    bad_step = await logged_in.put(
        "/api/v1/setup/progress", json={"steps": {"bogus": "done"}}, headers=csrf
    )
    assert bad_step.status_code == 422
    bad_value = await logged_in.put(
        "/api/v1/setup/progress", json={"steps": {"household": "maybe"}}, headers=csrf
    )
    assert bad_value.status_code == 422
    assert (await logged_in.put("/api/v1/setup/progress", json={"steps": {}})).status_code == 403


async def test_the_people_step_is_a_setup_step(logged_in: httpx.AsyncClient) -> None:
    csrf = {"X-CSRF-Token": (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]}
    r = await logged_in.put(
        "/api/v1/setup/progress",
        json={"steps": {"household": "done", "people": "skipped"}},
        headers=csrf,
    )
    assert r.status_code == 200, r.text
    assert r.json()["setup_progress"] == {"household": "done", "people": "skipped"}
