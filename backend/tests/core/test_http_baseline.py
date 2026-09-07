import httpx


async def test_health_and_ready(client: httpx.AsyncClient) -> None:
    assert (await client.get("/api/v1/health")).json() == {"status": "ok"}
    r = await client.get("/api/v1/ready")
    assert r.status_code == 200 and r.json()["database"] == "ok"


async def test_security_headers_on_every_response(client: httpx.AsyncClient) -> None:
    h = (await client.get("/api/v1/health")).headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["referrer-policy"] == "no-referrer"
    assert "frame-ancestors 'none'" in h["content-security-policy"]
    assert h["strict-transport-security"].startswith("max-age=63072000")
    assert "camera=()" in h["permissions-policy"]


async def test_404_is_problem_details(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/does-not-exist")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("application/problem+json")
    body = r.json()
    assert body["status"] == 404 and body["type"].endswith("/not-found")


async def test_request_id_is_echoed(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/health", headers={"X-Request-ID": "abc-123"})
    assert r.headers["x-request-id"] == "abc-123"
    r2 = await client.get("/api/v1/health")
    assert len(r2.headers["x-request-id"]) >= 16


async def test_openapi_hidden_in_production(client_prod: httpx.AsyncClient) -> None:
    assert (await client_prod.get("/openapi.json")).status_code == 404
