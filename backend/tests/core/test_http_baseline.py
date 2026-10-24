import httpx
import pytest
from fastapi import FastAPI

from finpanel.core.config import reset_settings_cache
from finpanel.main import create_app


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
    assert h["cache-control"] == "no-store"


async def test_only_a_route_that_says_how_is_cached() -> None:
    """The middleware's no-store is the default: a route that sets its own Cache-Control (only
    a listing's logo, `private`) keeps it, and every other answer, errors included, is
    no-store."""
    from fastapi import Response
    from starlette.applications import Starlette
    from starlette.routing import Route

    from finpanel.core.security import SecurityHeadersMiddleware

    async def cached(_: object) -> Response:
        return Response(b"x", headers={"Cache-Control": "private, max-age=60"})

    async def plain(_: object) -> Response:
        return Response(b"x")

    app = Starlette(routes=[Route("/cached", cached), Route("/plain", plain)])
    app.add_middleware(SecurityHeadersMiddleware)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
        assert (await c.get("/cached")).headers["cache-control"] == "private, max-age=60"
        assert (await c.get("/plain")).headers["cache-control"] == "no-store"
        missing = await c.get("/missing")
        assert missing.status_code == 404 and missing.headers["cache-control"] == "no-store"
        assert (await c.get("/cached")).headers["x-content-type-options"] == "nosniff"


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


async def test_openapi_paths_are_relative_to_the_api_prefix(client: httpx.AsyncClient) -> None:
    schema = (await client.get("/openapi.json")).json()
    assert schema["servers"] == [{"url": "/api/v1"}]
    assert "/auth/login" in schema["paths"]
    for path in schema["paths"]:
        assert path.startswith("/")
        assert not path.startswith("/api/")


async def test_429_carries_security_headers_and_request_id(
    monkeypatch: pytest.MonkeyPatch, pg_url: str
) -> None:
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_AUTH_PER_MINUTE", "1")
    reset_settings_cache()
    application = create_app()
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            # 404s under /api/v1/auth/ still count toward the rate limit; no real auth
            # route is needed to trip it.
            await c.get("/api/v1/auth/anything")
            r = await c.get("/api/v1/auth/anything")
    assert r.status_code == 429
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert r.headers["strict-transport-security"].startswith("max-age=63072000")
    assert "camera=()" in r.headers["permissions-policy"]
    assert len(r.headers["x-request-id"]) >= 16


async def test_api_rate_limit_setting_reaches_the_catch_all_limiter(
    monkeypatch: pytest.MonkeyPatch, pg_url: str
) -> None:
    monkeypatch.setenv("FINPANEL_RATE_LIMIT_API_PER_MINUTE", "1")
    reset_settings_cache()
    application = create_app()
    async with application.router.lifespan_context(application):
        transport = httpx.ASGITransport(app=application)
        async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
            first = await c.get("/api/v1/health")
            second = await c.get("/api/v1/health")
    assert first.status_code != 429
    assert second.status_code == 429


async def test_500_carries_security_headers_and_hides_detail(
    app: FastAPI, client: httpx.AsyncClient
) -> None:
    async def boom() -> None:
        raise RuntimeError("secret-detail")

    app.add_api_route("/api/v1/_boom", boom)

    r = await client.get("/api/v1/_boom")
    assert r.status_code == 500
    assert r.headers["content-type"].startswith("application/problem+json")
    # The page shows the title when there is no detail: plain words, no "server".
    assert r.json()["title"] == "Something went wrong"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["referrer-policy"] == "no-referrer"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert r.headers["strict-transport-security"].startswith("max-age=63072000")
    assert "camera=()" in r.headers["permissions-policy"]
    assert len(r.headers["x-request-id"]) >= 16
    assert "secret-detail" not in r.text


async def test_422_carries_field_level_errors(client: httpx.AsyncClient) -> None:
    r = await client.post("/api/v1/auth/login", json={"username": "ab", "password": ""})
    assert r.status_code == 422
    body = r.json()
    assert body["type"].endswith("/validation-error")
    fields = {e["field"]: e["message"] for e in body["errors"]}
    assert set(fields) == {"username", "password"}
    assert "3 characters" in fields["username"]
    assert "1 character" in fields["password"]
    # Human-readable summary without pydantic's "body." location prefix.
    assert "body." not in body["detail"]
    assert body["detail"].startswith("username: ")


async def test_ready_names_the_process_that_answered(client: httpx.AsyncClient) -> None:
    body = (await client.get("/api/v1/ready")).json()
    assert len(body["boot_id"]) == 16 and body["status"] == "ok"
