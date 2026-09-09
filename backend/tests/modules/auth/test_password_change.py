import httpx
from fastapi import FastAPI

from finpanel.modules.auth.models import User


async def test_change_password_revokes_other_sessions(
    logged_in: httpx.AsyncClient, user: User, app: FastAPI
) -> None:
    other = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    await other.post(
        "/api/v1/auth/login", json={"username": user.username, "password": "Pa55word!x"}
    )
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post(
        "/api/v1/auth/password",
        json={"current_password": "Pa55word!x", "new_password": "N3w-Passw0rd!!"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 204
    assert (await logged_in.get("/api/v1/auth/session")).status_code == 200
    assert (await other.get("/api/v1/auth/session")).status_code == 401
    fresh = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://testserver")
    assert (
        await fresh.post(
            "/api/v1/auth/login",
            json={"username": user.username, "password": "N3w-Passw0rd!!"},
        )
    ).status_code == 200
    await other.aclose()
    await fresh.aclose()


async def test_change_password_rejects_wrong_current_and_weak_new(
    logged_in: httpx.AsyncClient,
) -> None:
    csrf = (await logged_in.get("/api/v1/auth/session")).json()["csrf_token"]
    r = await logged_in.post(
        "/api/v1/auth/password",
        json={"current_password": "nope", "new_password": "N3w-Passw0rd!!"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 400
    r = await logged_in.post(
        "/api/v1/auth/password",
        json={"current_password": "Pa55word!x", "new_password": "alllowercaseandlong1"},
        headers={"X-CSRF-Token": csrf},
    )
    assert r.status_code == 422
