"""INF-2: the API answers only for finpanel's own name (FINPANEL_PUBLIC_URL's host) and the
loopback names a healthcheck or a local trial uses. A page that DNS-rebinds its own name to a
loopback-bound finpanel gets nothing, nor a fresh rate-limit bucket per forged address."""

from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI

from finpanel.core.hosts import host_allowed, host_name, public_host


async def _get(app: FastAPI, host: str, path: str = "/api/v1/setup/status") -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
        return await c.get(path, headers={"Host": host})


@pytest.mark.parametrize(
    "host",
    [
        "testserver",  # the suite's FINPANEL_PUBLIC_URL host
        "TestServer:8443",  # any port, any case: nginx passes $host without its port
        "localhost:8080",  # http://localhost trials, scripts/smoke.sh, e2e
        "127.0.0.1:8000",  # the image's HEALTHCHECK
        "[::1]:8000",
        "192.168.1.20:8080",  # a proxy forwarding its upstream address, a LAN visit
        "web:8080",  # a Docker service name
        "finpanel.localhost:8443",  # docs/guides/https.md's Caddy recipe
        "nas.local",
    ],
)
async def test_finpanels_own_names_are_served(app: FastAPI, host: str) -> None:
    r = await _get(app, host)
    assert r.status_code == 200, r.text


@pytest.mark.parametrize(
    "host", ["rebind.example", "testserver.rebind.example", "localhost.rebind.example", "", "_"]
)
async def test_any_other_name_is_refused_before_anything_runs(app: FastAPI, host: str) -> None:
    r = await _get(app, host)
    assert r.status_code == 421
    assert r.headers["content-type"].startswith("application/problem+json")
    assert r.headers["x-content-type-options"] == "nosniff"  # security headers still apply


async def test_refused_hosts_never_reach_the_sign_in_rate_limit(app: FastAPI) -> None:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as c:
        r = await c.post(
            "/api/v1/auth/login",
            json={"username": "x", "password": "y"},
            headers={"Host": "rebind.example", "X-Real-IP": "203.0.113.7"},
        )
    assert r.status_code == 421


@pytest.mark.parametrize("path", ["/api/v1/health", "/api/v1/ready"])
async def test_health_answers_under_any_name(app: FastAPI, path: str) -> None:
    # An uptime monitor may use the machine's LAN address; these carry nothing.
    r = await _get(app, "192.168.1.20:8080", path)
    assert r.status_code == 200


def test_host_name_parsing() -> None:
    assert host_name("Finpanel.Example.com:443") == "finpanel.example.com"
    assert host_name("finpanel.example.com.") == "finpanel.example.com"
    assert host_name("[::1]:8000") == "::1"
    assert host_name("") == ""
    public = public_host("https://Finpanel.example.com:8443/")
    assert public == "finpanel.example.com"
    assert host_allowed("finpanel.example.com", public)
    assert not host_allowed("finpanel.example.com.evil.example", public)
    assert not host_allowed("evil.example", public)
    assert host_allowed("10.0.0.5", public) and host_allowed("::1", public)
