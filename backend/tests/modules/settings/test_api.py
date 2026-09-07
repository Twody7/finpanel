import httpx


async def _h(c: httpx.AsyncClient) -> dict[str, str]:
    return {"X-CSRF-Token": (await c.get("/api/v1/auth/session")).json()["csrf_token"]}


async def test_schema_lists_registered_keys_with_defaults(logged_in: httpx.AsyncClient) -> None:
    items = {i["key"]: i for i in (await logged_in.get("/api/v1/settings/schema")).json()}
    assert items["security.session_idle_minutes"]["value"] == 30
    assert items["enable_banking.private_key"]["is_secret"] is True
    assert items["enable_banking.private_key"]["is_set"] is False


async def test_set_secret_never_returned(logged_in: httpx.AsyncClient) -> None:
    h = await _h(logged_in)
    pem = (
        "-----BEGIN PRIVATE KEY-----\n"
        "MIIBVwIBADANBgkqhkiG9w0BAQEFAASCAUEwggE9AgEAAkEA\n"
        "-----END PRIVATE KEY-----"
    )
    r = await logged_in.put(
        "/api/v1/settings/enable_banking.private_key", json={"value": pem}, headers=h
    )
    assert r.status_code == 200
    body = r.json()
    assert body["is_set"] is True and body["value"] is None and body["hint"] == "----"
    assert "BEGIN" not in r.text
    r = await logged_in.put(
        "/api/v1/settings/enable_banking.private_key", json={"value": "not pem"}, headers=h
    )
    assert r.status_code == 400


async def test_validator_and_unknown_key(logged_in: httpx.AsyncClient) -> None:
    h = await _h(logged_in)
    assert (
        await logged_in.put(
            "/api/v1/settings/security.session_idle_minutes", json={"value": 2}, headers=h
        )
    ).status_code == 400
    assert (
        await logged_in.put("/api/v1/settings/nope.key", json={"value": 1}, headers=h)
    ).status_code == 404
    assert (
        await logged_in.delete("/api/v1/settings/security.session_idle_minutes", headers=h)
    ).status_code == 204


async def test_probe_not_implemented(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.post("/api/v1/settings/probe/enable_banking", headers=await _h(logged_in))
    assert r.status_code == 200 and r.json()["status"] == "not_implemented"
    assert (
        await logged_in.post("/api/v1/settings/probe/nothing", headers=await _h(logged_in))
    ).status_code == 404
