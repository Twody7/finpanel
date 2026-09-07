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
