"""`finpanel.cli reset-account`: remove the login so the setup wizard can create a new one."""

from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select, text

from finpanel import cli
from finpanel.core.audit import AuditLog
from finpanel.modules.auth.models import User
from finpanel.modules.auth.service import reset_account
from finpanel.modules.household.models import Household
from tests.conftest import BOOTSTRAP_TOKEN


async def test_reset_removes_users_and_sessions_but_keeps_household(
    app: FastAPI, logged_in: httpx.AsyncClient, household: Household
) -> None:
    async with app.state.session_factory() as s:
        removed = await reset_account(s)
        await s.commit()
    assert removed == ["dave"]

    async with app.state.session_factory() as s:
        assert (await s.execute(select(User))).first() is None
        assert (await s.execute(text("select count(*) from session"))).scalar_one() == 0
        assert (await s.get(Household, household.id)) is not None
        row = (
            await s.execute(select(AuditLog).where(AuditLog.action == "auth.account_reset"))
        ).scalar_one()
        assert row.actor_user_id is None
        assert row.metadata_["usernames"] == ["dave"]

    # The old cookie is dead and the wizard is open again for a fresh account.
    assert (await logged_in.get("/api/v1/auth/session")).status_code == 401
    status = (await logged_in.get("/api/v1/setup/status")).json()
    assert status["needs_bootstrap"] is True
    r = await logged_in.post(
        "/api/v1/setup/bootstrap",
        json={
            "username": "newuser",
            "password": "Pa55word!x-long",
            "bootstrap_token": BOOTSTRAP_TOKEN,
        },
    )
    assert r.status_code == 200


async def test_reset_with_no_users_is_a_no_op(app: FastAPI, household: Household) -> None:
    async with app.state.session_factory() as s:
        assert await reset_account(s) == []
        await s.commit()
    async with app.state.session_factory() as s:
        assert (await s.execute(select(AuditLog))).first() is None


def test_cli_refuses_without_confirmation_when_not_interactive(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert cli.main(["reset-account"]) == 2
    assert "--yes" in capsys.readouterr().err


def test_cli_reset_account_end_to_end(
    app: FastAPI, user: User, capsys: pytest.CaptureFixture[str]
) -> None:
    assert cli.main(["reset-account", "--yes"]) == 0
    captured = capsys.readouterr()
    assert "dave" in captured.out and "/setup" in captured.out
    # The suite sets FINPANEL_BOOTSTRAP_TOKEN: a reset can't rotate it, and says so.
    assert "FINPANEL_BOOTSTRAP_TOKEN" in captured.err


async def _lock(app: FastAPI, user: User) -> None:
    from datetime import UTC, datetime, timedelta

    async with app.state.session_factory() as s:
        u = await s.get(User, user.id)
        assert u is not None
        u.failed_login_count = 9
        u.locked_until = datetime.now(UTC) + timedelta(minutes=40)
        await s.commit()


async def test_cli_unlock_lifts_a_lock_and_keeps_the_person(
    app: FastAPI, user: User, capsys: pytest.CaptureFixture[str]
) -> None:
    """A lock a stranger keeps up is lifted from the host without deleting anyone."""
    import asyncio

    await _lock(app, user)
    assert await asyncio.to_thread(cli.main, ["unlock", "DAVE"]) == 0
    assert "dave" in capsys.readouterr().out
    async with app.state.session_factory() as s:
        u = await s.get(User, user.id)
        assert u is not None
        assert (u.failed_login_count, u.locked_until) == (0, None)
        assert u.totp_enabled  # nothing else about the sign-in changes
        row = (
            await s.execute(select(AuditLog).where(AuditLog.action == "auth.unlocked"))
        ).scalar_one()
        assert row.actor_user_id is None and row.target_id == str(user.id)


async def test_cli_unlock_names_an_unknown_username(
    app: FastAPI, user: User, capsys: pytest.CaptureFixture[str]
) -> None:
    import asyncio

    assert await asyncio.to_thread(cli.main, ["unlock", "ghost"]) == 1
    assert "ghost" in capsys.readouterr().err
