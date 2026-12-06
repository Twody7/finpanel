from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog, record
from finpanel.modules.auth.models import User


async def test_audit_listing_and_filter(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get("/api/v1/audit?limit=50")
    assert r.status_code == 200
    actions = [i["action"] for i in r.json()["items"]]
    assert "login.success" in actions and "user.created" in actions
    only = await logged_in.get("/api/v1/audit?action=login.success")
    assert {i["action"] for i in only.json()["items"]} == {"login.success"}
    assert only.json()["total"] >= 1


async def test_audit_action_filter_matches_by_prefix_case_insensitively(
    logged_in: httpx.AsyncClient, user: User
) -> None:
    # logged_in already left a login.success row; add a login.failure one alongside it so
    # the prefix has more than one action to actually narrow down.
    await logged_in.post("/api/v1/auth/login", json={"username": user.username, "password": "nope"})
    r = await logged_in.get("/api/v1/audit", params={"action": "LOGIN"})
    assert r.status_code == 200
    actions = {i["action"] for i in r.json()["items"]}
    assert actions == {"login.success", "login.failure"}


async def test_audit_action_filter_prefix_matching_nothing_is_empty(
    logged_in: httpx.AsyncClient,
) -> None:
    r = await logged_in.get("/api/v1/audit", params={"action": "nope.nothing"})
    assert r.status_code == 200
    assert r.json()["items"] == []
    assert r.json()["total"] == 0


async def test_audit_action_filter_treats_percent_and_underscore_literally(
    logged_in: httpx.AsyncClient, user: User
) -> None:
    await logged_in.post("/api/v1/auth/login", json={"username": user.username, "password": "nope"})
    # "log_n" would match "login" as a wildcard pattern if "_" were not escaped.
    underscore = await logged_in.get("/api/v1/audit", params={"action": "log_n"})
    assert underscore.json()["total"] == 0
    # No stored action contains a literal "%", so this must find nothing rather than being
    # treated as a wildcard that matches everything starting with "login".
    percent = await logged_in.get("/api/v1/audit", params={"action": "login%"})
    assert percent.json()["total"] == 0


async def test_audit_log_is_immutable(db: AsyncSession) -> None:
    await record(
        db,
        "login.success",
        actor_user_id=None,
        target_type="user",
        target_id="x",
        metadata={},
    )
    await db.flush()

    update_result = await db.execute(text("UPDATE audit_log SET action = 'tampered'"))
    assert update_result.rowcount == 0

    delete_result = await db.execute(text("DELETE FROM audit_log"))
    assert delete_result.rowcount == 0

    row = (await db.execute(text("SELECT action FROM audit_log"))).scalar_one()
    assert row == "login.success"


async def test_prune_audit_log_deletes_old_rows(db: AsyncSession) -> None:
    yesterday = datetime.now(UTC) - timedelta(days=1)
    row = AuditLog(
        actor_user_id=None,
        action="login.success",
        target_type="user",
        target_id="x",
        metadata_={},
        created_at=yesterday,
    )
    db.add(row)
    await db.flush()

    deleted = (await db.execute(text("SELECT prune_audit_log(0)"))).scalar_one()
    assert deleted >= 1

    remaining = (
        await db.execute(text("SELECT count(*) FROM audit_log WHERE id = :id"), {"id": row.id})
    ).scalar_one()
    assert remaining == 0


async def test_an_offset_past_any_log_is_a_422_not_a_500(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get("/api/v1/audit", params={"offset": 2**63})
    assert r.status_code == 422
