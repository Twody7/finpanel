import httpx
import pytest
from fastapi import FastAPI

from finpanel.core.config import reset_settings_cache
from finpanel.modules.auth.models import User
from finpanel.modules.household.models import Household


async def test_status_reports_bootstrap_needed(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/setup/status")
    assert r.json() == {"needs_bootstrap": True, "setup_completed": False}


async def test_bootstrap_uses_existing_household_with_no_user(
    client: httpx.AsyncClient, household: Household
) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap", json={"email": "new@example.com", "password": "Pa55word!x-long"}
    )
    assert r.status_code == 200
    me = await client.get("/api/v1/auth/session")
    assert me.json()["user"]["email"] == "new@example.com"


async def test_bootstrap_creates_household_user_and_session(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap", json={"email": "Ana@Example.com", "password": "Pa55word!x-long"}
    )
    assert r.status_code == 200 and "finpanel_session=" in r.headers["set-cookie"]
    me = await client.get("/api/v1/auth/session")
    assert me.json()["user"]["email"] == "ana@example.com"
    assert me.json()["user"]["setup_completed"] is False
    assert (await client.get("/api/v1/setup/status")).json()["needs_bootstrap"] is False
    # cleanup for other tests
    async with app.state.session_factory() as s:
        from sqlalchemy import text

        await s.execute(
            text(
                'truncate audit_log, session, pre_auth, setting, category, "user", '
                "household, job_run cascade"
            )
        )
        await s.commit()


async def test_bootstrap_disabled_once_a_user_exists(client: httpx.AsyncClient, user: User) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap", json={"email": "x@y.z", "password": "Pa55word!x-long"}
    )
    assert r.status_code == 409


async def test_bootstrap_token_required_when_configured(
    monkeypatch: pytest.MonkeyPatch, pg_url: str
) -> None:
    from finpanel.main import create_app

    monkeypatch.setenv("FINPANEL_BOOTSTRAP_TOKEN", "join-me")
    reset_settings_cache()
    application = create_app()
    async with application.router.lifespan_context(application):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=application), base_url="https://testserver"
        ) as c:
            r = await c.post(
                "/api/v1/setup/bootstrap", json={"email": "x@y.z", "password": "Pa55word!x-long"}
            )
            assert r.status_code == 403
            r = await c.post(
                "/api/v1/setup/bootstrap",
                json={
                    "email": "x@y.z",
                    "password": "Pa55word!x-long",
                    "bootstrap_token": "join-me",
                },
            )
            assert r.status_code == 200
            async with application.state.session_factory() as s:
                from sqlalchemy import text

                await s.execute(
                    text(
                        'truncate audit_log, session, pre_auth, setting, category, "user", '
                        "household, job_run cascade"
                    )
                )
                await s.commit()
