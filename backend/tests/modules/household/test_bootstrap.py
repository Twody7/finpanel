import asyncio
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text

from finpanel.core.config import get_settings, reset_settings_cache
from finpanel.core.errors import Conflict
from finpanel.modules.auth.models import User
from finpanel.modules.household import service as household_service
from finpanel.modules.household.models import Household
from tests.conftest import BOOTSTRAP_TOKEN


async def test_status_reports_bootstrap_needed(client: httpx.AsyncClient) -> None:
    r = await client.get("/api/v1/setup/status")
    assert r.json() == {
        "needs_bootstrap": True,
        "setup_completed": False,
        "bootstrap_token_required": True,
    }


async def test_bootstrap_uses_existing_household_with_no_user(
    client: httpx.AsyncClient, household: Household
) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap",
        json={
            "username": "newuser",
            "password": "Pa55word!x-long",
            "bootstrap_token": BOOTSTRAP_TOKEN,
        },
    )
    assert r.status_code == 200
    me = await client.get("/api/v1/auth/session")
    assert me.json()["user"]["username"] == "newuser"


async def test_bootstrap_creates_household_user_and_session(
    client: httpx.AsyncClient, app: FastAPI
) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap",
        json={
            "username": "dave",
            "password": "Pa55word!x-long",
            "bootstrap_token": BOOTSTRAP_TOKEN,
        },
    )
    assert r.status_code == 200 and "finpanel_session=" in r.headers["set-cookie"]
    me = await client.get("/api/v1/auth/session")
    assert me.json()["user"]["username"] == "dave"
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


async def test_bootstrap_normalises_username(app: FastAPI, household: Household) -> None:
    """The service layer trims the username but keeps its case; uniqueness is case-insensitive."""
    async with app.state.session_factory() as s:
        await household_service.bootstrap(
            s,
            username="  Dave  ",
            password="Pa55word!x-long",
            ip=None,
            user_agent=None,
            settings=app.state.settings,
            keys=app.state.data_keys,
        )
        await s.commit()

    async with app.state.session_factory() as s:
        from sqlalchemy import text as _text

        stored = (await s.execute(select(User))).scalar_one()
        assert stored.username == "Dave"
        await s.execute(
            _text(
                'truncate audit_log, session, pre_auth, setting, category, "user", '
                "household, job_run cascade"
            )
        )
        await s.commit()


async def test_bootstrap_disabled_once_a_user_exists(client: httpx.AsyncClient, user: User) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap",
        json={"username": "xyz", "password": "Pa55word!x-long", "bootstrap_token": BOOTSTRAP_TOKEN},
    )
    assert r.status_code == 409
    assert r.json()["detail"] == "This finpanel has already been set up."


async def test_bootstrap_serialises_concurrent_callers_via_advisory_lock(
    app: FastAPI, monkeypatch: pytest.MonkeyPatch
) -> None:
    """TOCTOU guard: without the advisory lock, a second caller's `has_users()` can read
    False in the gap between a first caller's own check and its commit; by the time the
    second caller reaches its own household lookup, the first caller's household may already
    be committed, so it finds it, skips the singleton insert (no unique-constraint conflict
    to catch the race), and silently creates a second user + session instead of raising
    Conflict. This forces that exact interleaving: the first caller's `has_users()` call is
    gated so it returns only after a concurrent second caller has had a chance to run (and,
    with the fix, to block on the advisory lock the first caller is holding)."""
    factory = app.state.session_factory
    settings = app.state.settings
    keys = app.state.data_keys

    real_has_users = household_service.has_users
    reached_gate = asyncio.Event()
    release_gate = asyncio.Event()
    gated_once = False

    async def gated_has_users(session: object) -> bool:
        nonlocal gated_once
        result = await real_has_users(session)  # type: ignore[arg-type]
        if not gated_once:
            gated_once = True
            reached_gate.set()
            await release_gate.wait()
        return result

    monkeypatch.setattr(household_service, "has_users", gated_has_users)

    results: dict[str, BaseException | None] = {}

    async def run(label: str, username: str) -> None:
        async with factory() as s:
            try:
                await household_service.bootstrap(
                    s,
                    username=username,
                    password="Pa55word!x-long",
                    ip=None,
                    user_agent=None,
                    settings=settings,
                    keys=keys,
                )
                await s.commit()
                results[label] = None
            except BaseException as exc:  # noqa: BLE001 - recorded for the assertion below
                results[label] = exc

    async def orchestrate() -> None:
        task1 = asyncio.create_task(run("first", "first"))
        await reached_gate.wait()  # the first caller has checked has_users() and is gated
        task2 = asyncio.create_task(run("second", "second"))
        # Give the second caller a real chance to run: either it completes entirely
        # (pre-fix bug) or it blocks on the advisory lock the first caller holds (fixed).
        await asyncio.sleep(0.2)
        release_gate.set()
        await asyncio.gather(task1, task2)

    await asyncio.wait_for(orchestrate(), timeout=10)

    outcomes = sorted(
        ("conflict" if isinstance(exc, Conflict) else "ok") for exc in results.values()
    )
    assert outcomes == ["conflict", "ok"], (
        "exactly one concurrent bootstrap() call must succeed and the other must raise "
        f"Conflict; got {results}"
    )

    async with factory() as s:
        assert (await s.execute(select(func.count()).select_from(User))).scalar_one() == 1
        await s.execute(
            text(
                'truncate audit_log, session, pre_auth, setting, category, "user", '
                "household, job_run cascade"
            )
        )
        await s.commit()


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
                "/api/v1/setup/bootstrap",
                json={
                    "username": "xyz",
                    "password": "Pa55word!x-long",
                    "bootstrap_token": BOOTSTRAP_TOKEN,
                },
            )
            assert r.status_code == 403
            r = await c.post(
                "/api/v1/setup/bootstrap",
                json={
                    "username": "xyz",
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


async def test_bootstrap_rejects_weak_password_with_field_error(client: httpx.AsyncClient) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap",
        json={
            "username": "Dave",
            "password": "correcthorsebatterystaple",
            "bootstrap_token": BOOTSTRAP_TOKEN,
        },
    )
    assert r.status_code == 422
    errors = {e["field"]: e["message"] for e in r.json()["errors"]}
    assert set(errors) == {"password"}
    assert errors["password"].startswith("Use at least 12 characters, including")
    assert "Value error" not in r.text


async def test_bootstrap_needs_the_generated_token_when_none_is_configured(
    monkeypatch: pytest.MonkeyPatch, pg_url: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """No FINPANEL_BOOTSTRAP_TOKEN: the api mints one at start-up, stores it under the data dir,
    prints it, and refuses bootstrap without it. This is what closes the first-visitor race."""
    from finpanel.core import bootstrap_token
    from finpanel.main import create_app

    monkeypatch.delenv("FINPANEL_BOOTSTRAP_TOKEN")
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path))
    reset_settings_cache()
    application = create_app()
    async with application.router.lifespan_context(application):
        token = bootstrap_token.token_path(get_settings()).read_text().strip()
        assert token and token in capsys.readouterr().err
        status = (await client_for(application).get("/api/v1/setup/status")).json()
        assert status["bootstrap_token_required"] is True
        r = await client_for(application).post(
            "/api/v1/setup/bootstrap", json={"username": "xyz", "password": "Pa55word!x-long"}
        )
        assert r.status_code == 403
        r = await client_for(application).post(
            "/api/v1/setup/bootstrap",
            json={"username": "xyz", "password": "Pa55word!x-long", "bootstrap_token": token},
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


def client_for(application: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application), base_url="https://testserver"
    )


async def test_a_non_ascii_setup_token_is_refused_not_a_500(client: httpx.AsyncClient) -> None:
    r = await client.post(
        "/api/v1/setup/bootstrap",
        json={"username": "xyz", "password": "Pa55word!x-long", "bootstrap_token": "é-token"},
    )
    assert r.status_code == 403


async def test_reset_account_retires_the_old_token_without_a_restart(
    monkeypatch: pytest.MonkeyPatch, pg_url: str, tmp_path: Path
) -> None:
    """`reset-account` rotates the stored token while the api runs: from then on the old one
    (printed in the api log at the first start) is refused, and the new one works."""
    from finpanel.core import bootstrap_token
    from finpanel.main import create_app

    monkeypatch.delenv("FINPANEL_BOOTSTRAP_TOKEN")
    monkeypatch.setenv("FINPANEL_DATA_DIR", str(tmp_path))
    reset_settings_cache()
    application = create_app()
    body = {"username": "xyz", "password": "Pa55word!x-long"}
    async with application.router.lifespan_context(application):
        old = bootstrap_token.token_path(get_settings()).read_text().strip()
        new = bootstrap_token.rotate(get_settings())
        assert new != old
        try:
            async with client_for(application) as c:
                r = await c.post("/api/v1/setup/bootstrap", json={**body, "bootstrap_token": old})
                assert r.status_code == 403
                r = await c.post(
                    "/api/v1/setup/restore", headers={"X-Setup-Token": old}, files={"x": b""}
                )
                assert r.status_code == 403
                r = await c.post("/api/v1/setup/bootstrap", json={**body, "bootstrap_token": new})
                assert r.status_code == 200
        finally:
            async with application.state.session_factory() as s:
                await s.execute(
                    text(
                        'truncate audit_log, session, pre_auth, setting, category, "user", '
                        "household, job_run cascade"
                    )
                )
                await s.commit()
