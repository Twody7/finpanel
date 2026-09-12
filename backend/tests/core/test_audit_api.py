from datetime import UTC, datetime, timedelta

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from finpanel.core.audit import AuditLog, record


async def test_audit_listing_and_filter(logged_in: httpx.AsyncClient) -> None:
    r = await logged_in.get("/api/v1/audit?limit=50")
    assert r.status_code == 200
    actions = [i["action"] for i in r.json()["items"]]
    assert "login.success" in actions and "user.created" in actions
    only = await logged_in.get("/api/v1/audit?action=login.success")
    assert {i["action"] for i in only.json()["items"]} == {"login.success"}
    assert only.json()["total"] >= 1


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
